/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by these tests */
// The Lead, the reviewer and the chats with Codex in place of Claude. With the pretend Codex
// (agents/fixtures/fake-codex.mjs) and no program called "claude" to be found.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCodexAdapter } from "../agents/codex-adapter.ts";
import { fakeCodexArgs, type FakeCodex } from "../agents/codex-test-helpers.ts";
import { createCrew } from "../agents/crew.ts";
import { createOpencodeAdapter } from "../agents/opencode-adapter.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import { readyRegistry } from "../agents/test-helpers.ts";
import { createChatRunner } from "../chat/chat-runner.ts";
import { createLeadChatRunner } from "../chat/lead-chat.ts";
import { settled } from "../chat/test-helpers.ts";
import { git } from "../gate/test-helpers.ts";
import { runPlanning } from "../plan/run-planning.ts";
import { removeFolder } from "../remove-folder.ts";
import { runReview } from "../review/run-review.ts";
import { pickSkills } from "../shadow/pick-skills.ts";
import { openDatabase, type Database } from "../storage/db.ts";
import { listEvents } from "../storage/events.ts";
import { createTask } from "../storage/tasks.ts";
import { askLead } from "../team/ask-lead.ts";
import { chooseSkills, findBuildRole } from "../templates/roles.ts";
import { createFileTools } from "./file-tools.ts";
import { runReader, useThinkers } from "./run-reader.ts";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));
const CODEX = { tool: "codex", model: "gpt-5.5" };

let dir: string;
let repo: string;
let db: Database;
let recordFile: string;
let registry: AgentRegistry;
// Shared with the crew, so a test can change what the next run does.
const prefixArgs: string[] = [];
const does = (what: FakeCodex) => prefixArgs.splice(0, Infinity, ...fakeCodexArgs({ recordFile, ...what }));

const news = (method: string, params: object = {}) => ({ method, params });
const says = (text: string) => news("item/completed", { item: { type: "agentMessage", id: "m", text } });
const END = news("turn/completed", { turn: { status: "completed" } });
const answers = (answer: unknown, ...before: unknown[]) =>
  does({ lines: [...before, says(typeof answer === "string" ? answer : JSON.stringify(answer)), END] });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "reader-"));
  repo = join(dir, "repo");
  for (const name of ["repo", "tmp", "empty", "codex-home"]) mkdirSync(join(dir, name));
  writeFileSync(join(dir, "codex-home", "auth.json"), "made up");
  writeFileSync(join(repo, "a.txt"), "hello\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "--all");
  git(repo, "commit", "-q", "-m", "first");
  recordFile = join(dir, "record.jsonl");
  for (const name of ["TMPDIR", "TMP", "TEMP"]) vi.stubEnv(name, join(dir, "tmp"));
  db = openDatabase(":memory:");
  const adapter = {
    ...createCodexAdapter({ home: join(dir, "codex-home"), model: CODEX.model }),
    program: process.execPath,
  };
  registry = await readyRegistry([adapter]);
  const crew = createCrew(db, [adapter], registry, { prefixArgs });
  crew.set("lead", CODEX);
  useThinkers(db, crew.thinkerFor);
  does({});
});
afterEach(() => {
  vi.unstubAllEnvs();
  db.close();
  removeFolder(dir);
});

type Heard = { method?: string; params?: Record<string, unknown>; result?: { success: boolean } };
const records = () =>
  existsSync(recordFile)
    ? readFileSync(recordFile, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { step: string; heard: Heard[] })
    : [];
const theRun = () => records().find(({ step }) => step === "run")!;
const read = () =>
  runReader(db, "lead", {
    ...{ taskId: "t", agentId: "lead", prompt: "the question", cwd: repo, model: "opus" },
    ...{ tools: ["Read", "Grep", "Glob"], sandboxed: true, timeoutMs: 30_000 },
  }).done;

describe("a run of Codex that only reads", () => {
  it("gets three tools that read, and the app does the reading", async () => {
    answers("PASS", { call: ["read_file", { path: "a.txt" }] });
    const result = await read();
    expect(result).toMatchObject({
      ...{ resultText: "PASS", isError: false, exitCode: 0, said: null },
      init: { tools: ["Read", "Grep", "Glob"], mcpServers: 0 },
    });
    expect(result.init).not.toHaveProperty("refusal");
    const { heard } = theRun();
    const start = heard.find(({ method }) => method === "thread/start")!.params!;
    const tools = start.dynamicTools as { name: string }[];
    expect(tools.map(({ name }) => name).sort()).toEqual(["list_files", "read_file", "search_text"]);
    expect(start).toMatchObject({ model: CODEX.model });
    expect(start.baseInstructions).toMatch(/cannot change anything/);
    expect(heard.find(({ result }) => result !== undefined)).toMatchObject({ result: { success: true } });
    expect(readdirSync(join(dir, "tmp"))).toEqual([]); // nothing is left behind
  });

  it.each([
    ["write_file", { path: "new.txt", content: "x" }],
    ["edit_file", { path: "a.txt", old_text: "hello", new_text: "bye" }],
  ])("does not count when it asks for %s, and nothing changes", async (tool, input) => {
    answers("PASS", { call: [tool, input] });
    const { init } = await read();
    expect(init).toMatchObject({ tools: null, refusal: expect.stringContaining(tool) });
    expect(git(repo, "status", "--porcelain").trim()).toBe("");
  });

  // Also if a tool's adapter let such a call through.
  it("has no way to change a file in the app either", async () => {
    const work = createFileTools(repo, { readOnly: true });
    expect(await work({ tool: "write_file", input: { path: "new.txt", content: "x" } })).toMatchObject({
      ok: false,
    });
    expect(await work({ tool: "read_file", input: { path: "a.txt" } })).toMatchObject({ ok: true });
    expect(existsSync(join(repo, "new.txt"))).toBe(false);
  });

  it("does not count either when Codex only tells of such work", async () => {
    const item = { type: "dynamicToolCall", id: "c", tool: "write_file", arguments: {}, success: true };
    answers("PASS", news("item/completed", { item }));
    expect((await read()).init?.refusal).toMatch(/write_file/);
  });

  it("never gets the question without a proof of its limits", async () => {
    does({ answers: { "thread/start": { sandbox: { type: "dangerFullAccess" } } } });
    const { init, resultText } = await read();
    expect(init?.refusal).toEqual(expect.any(String));
    expect(resultText).toBeNull();
    expect(readFileSync(recordFile, "utf8")).not.toContain("the question");
  });

  it("gets pictures with the question", async () => {
    const picture = join(repo, "a.png");
    await runReader(db, "lead", {
      ...{ taskId: "t", agentId: "lead", prompt: "the question", cwd: repo, model: "opus" },
      ...{ images: [picture], tools: ["Read"], timeoutMs: 30_000 },
    }).done;
    const { input } = theRun().heard.find(({ method }) => method === "turn/start")!.params!;
    expect(input).toMatchObject([
      { type: "text", text: "the question" },
      { type: "localImage", path: picture },
    ]);
  });

  it("does not run once Codex is switched off", async () => {
    registry.setSwitch("codex", false);
    expect((await read()).init?.refusal).toMatch(/switched off/);
    expect(records().map(({ step }) => step)).not.toContain("run");
  });

  it("passes on what Codex itself said went wrong", async () => {
    const error = { message: "You have reached your usage limit" };
    does({
      lines: [news("error", { error }), news("turn/completed", { turn: { status: "failed", error } })],
    });
    expect(await read()).toMatchObject({ isError: true, resultText: null, said: error.message });
  });

  it("refuses a tool that cannot be held to it", () => {
    const { proof, ...rest } = createOpencodeAdapter();
    const adapter = { ...rest, proof: { ...proof!, provesReading: false } };
    useThinkers(db, () => ({ adapter, model: "a/b", problem: () => null }));
    expect(() => read()).toThrow("cannot be held to only reading");
  });
});

describe("with Codex as the Lead and no Claude", () => {
  const task = () =>
    createTask(db, { goal: "Add a form", allowedFiles: ["a.txt"], acceptanceTest: "npm test" });
  // Whatever ran, it was Codex: Claude is not even looked for.
  beforeEach(() => void vi.stubEnv("PATH", pathWithoutClaude()));
  const review = (taskId: string) =>
    runReview(db, { taskId, worktreePath: repo, changedFiles: ["a.txt"], checksSummary: "ok" });

  it.each([
    ["PASS\nGood work.", "pass"],
    ["FAIL\nThe name is wrong.", "fail"],
    ["Looks fine to me", "unclear"],
  ])("a review that says %j is: %s", async (text, verdict) => {
    answers(text);
    expect(await review(task().id)).toMatchObject({ verdict, findings: text, mayStillRun: false });
  });

  it("a review that tried to change something is no pass, and says why", async () => {
    answers("PASS", { call: ["write_file", { path: "a.txt", content: "x" }] });
    const { id } = task();
    expect(await review(id)).toMatchObject({ verdict: "unclear" });
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("hello\n");
    does({ answers: { "account/read": { account: null } } });
    const { verdict, findings } = await review(id);
    expect(verdict).toBe("unclear");
    expect(findings).toMatch(/^The reviewer could not work: ./);
  });

  it("the Lead decides on finished work", async () => {
    const ask = () => askLead(db, { taskId: "t", agentId: "lead", prompt: "?", folder: repo }, {}, () => {});
    answers("ACCEPT");
    expect(await ask()).toEqual({ text: "ACCEPT", mayStillRun: false });
    answers("ACCEPT", { call: ["write_file", { path: "a.txt", content: "x" }] });
    expect(await ask()).toEqual({ text: null, mayStillRun: false });
    const problems = listEvents(db, { taskId: "t" }).filter(({ payload }) => payload.kind === "sandbox");
    expect(problems).toHaveLength(1);
  });

  it("the skills are picked, or the usual ones are taken", async () => {
    const role = findBuildRole("mobile", "app")!;
    const input = { task: task(), userGoal: "an app", role, emptyDir: join(dir, "empty") };
    const skills = ["accessible-forms", "ui-states"];
    answers({ skills, reason: "It is a form." });
    expect(await pickSkills(db, input)).toMatchObject({ skills, source: "shadow" });
    answers("no idea");
    expect(await pickSkills(db, input)).toMatchObject({ skills: chooseSkills(role), source: "default" });
  });

  it("the plain chat answers", async () => {
    const runner = createChatRunner(db, { chatsDir: join(dir, "chats") });
    answers("Hello from here");
    const first = runner.start("hi");
    if (!first.ok) throw new Error("refused");
    expect(await settled(runner, first.chatId)).toMatchObject({
      state: "ready",
      turns: [{ answer: "Hello from here", reason: null }],
    });
    await expect.poll(() => runner.running()).toEqual([]);
    does({ answers: { "account/read": { account: null } } });
    runner.send(first.chatId, "and now?");
    const { turns } = await settled(runner, first.chatId);
    expect(turns[1]).toMatchObject({ state: "failed", answer: null, reason: expect.stringMatching(/./) });
    await runner.stopRunning();
  });

  it("the project chat answers", async () => {
    const runner = createLeadChatRunner(db, {
      ...{ projectDir: repo, scratchDir: join(dir, "scratch") },
      startPlan: () => {
        throw new Error("no plan was asked for");
      },
      describePlan: () => null,
    });
    const answer = { message: "Which colour?", choices: ["Blue", "Red"], proposal: null };
    answers(answer, { call: ["read_file", { path: "a.txt" }] });
    const started = runner.start("a page please", "web-dev");
    if (!started.ok) throw new Error("refused");
    expect(await settled(runner as never, started.chatId)).toMatchObject({
      state: "ready",
      turns: [{ answer, reason: null }],
    });
    await runner.stopRunning();
  });

  const planning = () =>
    runPlanning(
      db,
      { goal: "Add a login form", projectDir: repo, model: CODEX.model },
      registry.offer(),
      undefined,
      { scratchDir: join(dir, "scratch") },
    );

  it("a plan is made that only has Codex to give steps to", async () => {
    const step = {
      ...{ id: "t1", goal: "Make the form", allowed_files: ["form.ts"], acceptance_test: "npm test" },
      ...{ dependencies: [], role: "builder", assigned_agent: "codex", assignment_reason: "the only one" },
    };
    answers({ tasks: [step] }, { call: ["list_files", {}] });
    const plan = await planning();
    expect(plan).toMatchObject({ error: null, status: "proposed", model: CODEX.model });
    expect(plan.tasks).toMatchObject([{ assigned_agent: "codex" }]);
    const prompt = JSON.stringify(theRun().heard.find(({ method }) => method === "turn/start"));
    expect(prompt).not.toContain("claude-");
    expect(readdirSync(join(dir, "scratch"))).toEqual([]);
  });

  it("a plan that cannot be made says why", async () => {
    does({ answers: { "account/read": { account: null } } });
    expect(await planning()).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/^the lead could not work: ./),
    });
  });
});

describe("with Claude", () => {
  const fixture = () => {
    const file = join(dir, "claude.jsonl");
    const lines = [
      { type: "system", subtype: "init", tools: ["Read"], mcp_servers: [] },
      { type: "result", subtype: "success", is_error: false, result: "from Claude" },
    ];
    writeFileSync(file, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
    return file;
  };

  it("runs the program a test names, whoever leads", async () => {
    const argsFile = join(dir, "args.json");
    const extras = { prefixArgs: [FAKE_CLAUDE, "--fixture", fixture(), "--record-args", argsFile] };
    const opts = { taskId: "t", agentId: "lead", prompt: "?", cwd: repo, model: "sonnet", tools: ["Read"] };
    const { done } = runReader(db, "lead", { ...opts, sandboxed: true }, process.execPath, extras);
    expect(await done).toMatchObject({ resultText: "from Claude", said: null, init: { tools: ["Read"] } });
    const args = JSON.parse(readFileSync(argsFile, "utf8")) as string[];
    expect(args[args.indexOf("--model") + 1]).toBe("sonnet");
    expect(records()).toEqual([]);
  });

  it("is looked for when nobody was chosen", async () => {
    const other = openDatabase(":memory:");
    vi.stubEnv("PATH", pathWithoutClaude());
    const opts = { taskId: "t", agentId: "lead", prompt: "?", cwd: repo, model: "sonnet", tools: ["Read"] };
    const { exitCode, resultText } = await runReader(other, "lead", { ...opts, sandboxed: true }).done;
    expect(exitCode).not.toBe(0);
    expect(resultText).toBeNull();
    other.close();
  });
});

// Git has to stay. It can be in one folder with Claude, so outside Windows it gets a folder of its own.
function pathWithoutClaude(): string {
  const folders = (process.env.PATH ?? "").split(delimiter);
  if (process.platform === "win32") {
    const hasClaude = (folder: string) =>
      ["claude.exe", "claude.cmd"].some((name) => existsSync(join(folder, name)));
    return folders.filter((folder) => !hasClaude(folder)).join(delimiter);
  }
  const bin = join(dir, "bin");
  mkdirSync(bin);
  symlinkSync(
    folders.map((folder) => join(folder, "git")).find((file) => existsSync(file))!,
    join(bin, "git"),
  );
  return bin;
}
