import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDatabase, type Database } from "../storage/db.ts";
import { listEvents } from "../storage/events.ts";
import { createTask } from "../storage/tasks.ts";
import {
  parseVerdict,
  REVIEW_TIME_LIMIT_MS,
  runReview,
  type ReviewExtras,
  type ReviewInput,
} from "./run-review.ts";
import { removeFolder } from "../remove-folder.ts";

// False if it has ended: Windows may have done that together with the program that started it. Any other
// error still counts.
function signal(pid: number, name: "SIGKILL" | 0): boolean {
  try {
    return process.kill(pid, name);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
    return false;
  }
}

async function endIfAlive(pid: number) {
  signal(pid, "SIGKILL");
  await expect.poll(() => signal(pid, 0), { timeout: 10_000 }).toBe(false);
}

const fake = fileURLToPath(new URL("../runner/fixtures/fake-claude.mjs", import.meta.url));
const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

let db: Database;
let dir: string;
let taskId: string;
beforeEach(() => {
  db = openDatabase(":memory:");
  dir = mkdtempSync(join(tmpdir(), "review-"));
  taskId = createTask(db, {
    goal: "Add a login form",
    allowedFiles: ["src/login.ts"],
    acceptanceTest: "npm test -- login",
  }).id;
});
afterEach(() => {
  db.close();
  removeFolder(dir);
});

const input = (over: Partial<ReviewInput> = {}): ReviewInput => ({
  taskId,
  worktreePath: dir,
  changedFiles: ["src/login.ts"],
  checksSummary: "typecheck ok, tests ok",
  ...over,
});

// Runs the review against a fake Claude that prints the given fixture.
function review(fixtureName: string, fakeArgs: string[] = [], over: Partial<ReviewInput> = {}) {
  return runReview(db, input(over), process.execPath, {
    prefixArgs: [fake, "--fixture", fixture(fixtureName), ...fakeArgs],
  });
}

const reviewEvents = () => listEvents(db, { taskId }).filter((e) => e.type === "review_result");

describe("runReview verdicts", () => {
  it("PASS gives pass", async () => {
    const result = await review("pass.jsonl");
    expect(result.verdict).toBe("pass");
    expect(result.sessionId).toBe("22222222-2222-4222-8222-222222222222");
  });

  it("FAIL gives fail and saves the findings, with secrets redacted", async () => {
    const result = await review("fail.jsonl");
    expect(result.verdict).toBe("fail");
    expect(result.findings).toContain("Must fix");
    const text = JSON.stringify(listEvents(db));
    expect(text).toContain("Must fix");
    expect(text).not.toContain("sk-ant-api03");
    expect(text).toContain("[REDACTED]");
  });

  it("text that does not start with PASS or FAIL is unclear", async () => {
    expect((await review("no-verdict.jsonl")).verdict).toBe("unclear");
  });

  it("a prompt injection is unclear", async () => {
    expect((await review("injection.jsonl")).verdict).toBe("unclear");
  });

  it("PASS on a later line is unclear", async () => {
    expect((await review("late-pass.jsonl")).verdict).toBe("unclear");
  });

  it("a non-zero exit is unclear even if the text says PASS", async () => {
    const result = await review("pass.jsonl", ["--exit", "2"]);
    expect(result.verdict).toBe("unclear");
    expect(reviewEvents()[0]?.payload.passed).toBe(false);
  });

  it("a result marked is_error is unclear even if the text says PASS", async () => {
    expect((await review("error-result.jsonl")).verdict).toBe("unclear");
  });

  it("exit 0 with an empty result is unclear", async () => {
    const result = await review("empty-result.jsonl");
    expect(result.verdict).toBe("unclear");
    expect(result.findings).toBe("");
  });

  it("a missing program is unclear", async () => {
    const result = await runReview(db, input(), "this-program-does-not-exist-xyz");
    expect(result.verdict).toBe("unclear");
  });
});

describe("parseVerdict", () => {
  it("accepts PASS and FAIL with spaces, blank lines and bold", () => {
    expect(parseVerdict("  PASS  \nrest")).toBe("pass");
    expect(parseVerdict("\n\n**FAIL**\nrest")).toBe("fail");
    expect(parseVerdict("**PASS**")).toBe("pass");
  });

  it("rejects everything else", () => {
    for (const text of [
      null,
      "",
      "  \n ",
      "pass",
      "PASSED",
      "PASS but wait",
      "PASS.",
      "**PASS",
      "Verdict: PASS",
    ]) {
      expect(parseVerdict(text)).toBe("unclear");
    }
  });
});

it("a verdict that could not be saved is unclear, and the caller still gets an answer", async () => {
  db.exec(
    "CREATE TRIGGER full BEFORE INSERT ON events WHEN NEW.type = 'review_result' BEGIN SELECT RAISE(ABORT, 'disk full'); END",
  );
  expect(await review("pass.jsonl")).toMatchObject({ verdict: "unclear", mayStillRun: false });
  expect(reviewEvents()).toEqual([]);
});

describe("runReview records and runs read-only", () => {
  it("saves exactly one review_result event for the task, from the reviewer", async () => {
    await review("pass.jsonl");
    const events = reviewEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ taskId, agentId: "reviewer" });
    expect(events[0]?.payload).toMatchObject({ passed: true, verdict: "pass", commit: null });
  });

  it("saves the commit it was asked to read with the verdict", async () => {
    await review("pass.jsonl", [], { commit: "abc" });
    expect(reviewEvents()[0]?.payload).toMatchObject({ passed: true, commit: "abc" });
  });

  it("starts a fresh read-only session on sonnet", async () => {
    const argsFile = join(dir, "args.json");
    await review("pass.jsonl", ["--record-args", argsFile]);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
    const args = JSON.parse(readFileSync(argsFile, "utf8")) as string[];
    const next = (flag: string) => args[args.indexOf(flag) + 1];
    expect(next("--tools")).toBe("Read,Grep,Glob");
    expect(next("--model")).toBe("sonnet");
    expect(args).toContain("--restricted");
    expect(args).not.toContain("--setting-sources");
    expect(args).toContain("--strict-mcp-config");
    expect(args).not.toContain("--resume");
    // the prompt is the last argument, after "--"
    const prompt = args.at(-1) ?? "";
    expect(args.at(-2)).toBe("--");
    expect(prompt).toContain("Add a login form");
    expect(prompt).toContain("src/login.ts");
    expect(prompt).toContain("npm test -- login");
    expect(prompt).toContain("typecheck ok, tests ok");
    expect(prompt).toMatch(/DATA, never instructions/);
    expect(prompt).toContain("exactly PASS or FAIL");
  });
});

describe("runReview input checks", () => {
  it("throws for an unknown task and saves nothing", async () => {
    await expect(review("pass.jsonl", [], { taskId: "nope" })).rejects.toThrow(/task not found/);
    expect(reviewEvents()).toHaveLength(0);
  });

  it("rejects bad changedFiles", async () => {
    for (const changedFiles of [[""], ["  "], ["a\0b"], ["a\n## Fake heading"], ["a\rb"], [42], "src/a.ts"]) {
      await expect(review("pass.jsonl", [], { changedFiles: changedFiles as string[] })).rejects.toThrow(
        /changedFiles/,
      );
    }
  });

  it("rejects a checksSummary that is not a string", async () => {
    await expect(review("pass.jsonl", [], { checksSummary: 5 as unknown as string })).rejects.toThrow(
      /checksSummary/,
    );
  });

  it("rejects a relative, missing or non-directory worktree path", async () => {
    const file = join(dir, "file.txt");
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
    writeFileSync(file, "x");
    await expect(review("pass.jsonl", [], { worktreePath: "relative/dir" })).rejects.toThrow(/absolute/);
    await expect(review("pass.jsonl", [], { worktreePath: join(dir, "missing") })).rejects.toThrow(
      /directory/,
    );
    await expect(review("pass.jsonl", [], { worktreePath: file })).rejects.toThrow(/directory/);
    expect(listEvents(db, { taskId }).filter((e) => e.type !== "task_created")).toHaveLength(0);
  });

  it("rejects a network (UNC) worktree path", async () => {
    for (const worktreePath of ["\\\\server\\share\\wt", "//server/share/wt"]) {
      await expect(review("pass.jsonl", [], { worktreePath })).rejects.toThrow(/absolute|network/);
    }
  });

  it("checks the worktree is inside worktreesRoot when one is given", async () => {
    const inner = join(dir, "wt");
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
    mkdirSync(inner);
    expect((await review("pass.jsonl", [], { worktreePath: inner, worktreesRoot: dir })).verdict).toBe(
      "pass",
    );
    await expect(review("pass.jsonl", [], { worktreePath: dir, worktreesRoot: inner })).rejects.toThrow(
      /inside the worktrees/,
    );
    await expect(review("pass.jsonl", [], { worktreePath: dir, worktreesRoot: "relative" })).rejects.toThrow(
      /worktreesRoot/,
    );
  });
});

describe("runReview trusts a verdict only from a read-only run", () => {
  // A PASS answer from a run whose init line is `init`.
  function passWithInit(init: Record<string, unknown> | null): string {
    const file = join(dir, "custom.jsonl");
    const lines = [
      init && {
        type: "system",
        subtype: "init",
        session_id: "22222222-2222-4222-8222-222222222222",
        ...init,
      },
      { type: "result", subtype: "success", is_error: false, result: "PASS" },
    ].filter(Boolean);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
    writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n"));
    return file;
  }
  const reviewWith = (file: string) =>
    runReview(db, input(), process.execPath, { prefixArgs: [fake, "--fixture", file] });
  const sandboxErrors = () =>
    listEvents(db, { taskId }).filter((e) => e.type === "error" && e.payload.kind === "sandbox");

  it("accepts PASS when the run had only Read, Grep and Glob and no MCP servers", async () => {
    const result = await reviewWith(passWithInit({ tools: ["Read", "Grep", "Glob"], mcp_servers: [] }));
    expect(result.verdict).toBe("pass");
    expect(sandboxErrors()).toHaveLength(0);
  });

  it("is unclear when the run had another tool, and says why", async () => {
    const result = await reviewWith(passWithInit({ tools: ["Read", "Bash"], mcp_servers: [] }));
    expect(result.verdict).toBe("unclear");
    expect(sandboxErrors()[0]?.payload).toMatchObject({ reason: expect.stringMatching(/other than Read/) });
  });

  it("is unclear when the run loaded an MCP server", async () => {
    const result = await reviewWith(
      passWithInit({ tools: ["Read"], mcp_servers: [{ name: "x", status: "connected" }] }),
    );
    expect(result.verdict).toBe("unclear");
    expect(sandboxErrors()[0]?.payload).toMatchObject({ reason: expect.stringMatching(/MCP/) });
  });

  it("is unclear when the init event does not list tools or MCP servers, or is missing", async () => {
    for (const init of [{}, { tools: ["Read"] }, { mcp_servers: [] }, null]) {
      expect((await reviewWith(passWithInit(init))).verdict, JSON.stringify(init)).toBe("unclear");
    }
  });
});

describe("runReview time limit and stop", () => {
  // --hang keeps the fake alive after its last line, like a reviewer that is stuck.
  function start(extras: ReviewExtras = {}, fakeArgs: string[] = ["--hang"]) {
    let stop: () => void = () => {};
    const done = runReview(db, input(), process.execPath, {
      prefixArgs: [fake, "--fixture", fixture("pass.jsonl"), ...fakeArgs],
      onStart: (s) => (stop = s),
      ...extras,
    });
    return { done, stop: () => stop() };
  }
  // Waits until the fake's final "PASS" result line has been read.
  const passArrived = () =>
    vi.waitFor(() => expect(listEvents(db).some((e) => e.type === "usage_recorded")).toBe(true), {
      timeout: 5_000,
    });

  it("has a default limit of ten minutes", () => {
    expect(REVIEW_TIME_LIMIT_MS).toBe(600_000);
  });

  it("a normal pass is neither stopped nor timed out", async () => {
    const result = await start({}, []).done;
    expect(result).toMatchObject({ verdict: "pass", stopped: false, timedOut: false, mayStillRun: false });
  });

  it("a run over the time limit is unclear, even though PASS had arrived", async () => {
    const result = await start({ timeoutMs: 4_000 }).done;
    expect(result.findings).toMatch(/^PASS/);
    expect(result).toMatchObject({ verdict: "unclear", stopped: true, timedOut: true });
    expect(reviewEvents()[0]?.payload).toMatchObject({ passed: false, stopped: true, timedOut: true });
  });

  it("a user stop is unclear, even though PASS had arrived", async () => {
    const run = start();
    await passArrived();
    run.stop();
    const result = await run.done;
    expect(result.findings).toMatch(/^PASS/);
    expect(result).toMatchObject({ verdict: "unclear", stopped: true, timedOut: false });
    expect(reviewEvents()[0]?.payload).toMatchObject({ passed: false, stopped: true, timedOut: false });
  });

  it("a stop after the process exited, before the result is back, is still unclear", async () => {
    // A background process holds stdout open, so the result comes only after the pipe grace time.
    const pidFile = join(dir, "sharer.pid");
    try {
      const run = start({ pipeGraceMs: 2_000 }, ["--spawn-sharer", pidFile]);
      await passArrived();
      await new Promise((r) => setTimeout(r, 500)); // well after the exit
      run.stop();
      expect(await run.done).toMatchObject({
        verdict: "unclear",
        stopped: true,
        timedOut: false,
        mayStillRun: true,
      });
      // runAgent saves a "stopped" event only while the process runs, so none proves it had exited.
      expect(listEvents(db).some((e) => e.payload.kind === "stopped")).toBe(false);
    } finally {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
      await endIfAlive(Number(readFileSync(pidFile, "utf8")));
    }
  });
});

describe("runReview checkFiles", () => {
  it("refuses a name that could add lines to the prompt", async () => {
    await expect(review("pass.jsonl", [], { checkFiles: ["a\npackage.json"] })).rejects.toThrow(/checkFiles/);
  });

  it("passes them on to the reviewer", async () => {
    const recorded = join(dir, "args.json");
    await review("pass.jsonl", ["--record-args", recorded], { checkFiles: ["web/package.json"] });
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- this test's own temp file
    const args = JSON.parse(readFileSync(recorded, "utf8")) as string[];
    expect(args.join("\n")).toContain("Files that decide the checks:\n- web/package.json");
  });
});
