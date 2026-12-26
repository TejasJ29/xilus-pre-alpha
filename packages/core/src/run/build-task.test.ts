// How a task ends for a tool that must prove its limits before it starts. The proof itself is tested in
// runner/run-agent.test.ts, and the rest of a task in task-runner.test.ts.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createOpencodeAdapter } from "../agents/opencode-adapter.ts";
import {
  fakeOpencodeArgs,
  taskBench,
  type FakeOpencode,
  type TaskBench,
} from "../agents/opencode-test-helpers.ts";
import { readyRegistry } from "../agents/test-helpers.ts";
import { claudeAdapter } from "../agents/claude-adapter.ts";
import { planMessages } from "../storage/messages.ts";
import { commitAll } from "./plan-test-helpers.ts";
import { getTask } from "../storage/tasks.ts";

let bench: TaskBench;
beforeEach(() => {
  bench = taskBench();
});
afterEach(() => bench.close());

const command = process.execPath;
const adapter = createOpencodeAdapter({ model: "maker/some-model" });
const fake = (does: FakeOpencode) => ({ command, extras: { prefixArgs: fakeOpencodeArgs(does) } });
const claudeProgram = join(import.meta.dirname, "..", "runner", "fixtures", "fake-claude.mjs");
const claudeOutput = join(import.meta.dirname, "..", "runner", "fixtures", "builder.jsonl");

it("a task whose tool hangs in its proof runs out of time and is blocked", async () => {
  const { status, reason, committed } = await bench.run(adapter, {
    ...fake({ hang: "config" }),
    timeoutMs: 1_500,
  });
  expect({ status, reason, committed }).toEqual({
    status: "blocked",
    reason: "the builder ran out of time",
    committed: false,
  });
});

it("stopping the app during the proof blocks the task", async () => {
  const run = bench.run(adapter, fake({ hang: "paths" }));
  // The settings folder is made just before the first question.
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
  while (!existsSync(join(bench.dir, "agent-settings"))) await wait(20);
  await bench.stop();
  expect(await run).toMatchObject({ status: "blocked", committed: false });
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
  expect(readdirSync(join(bench.dir, "agent-settings"))).toEqual([]);
});

it("Claude gets no proof and no settings folder", async () => {
  expect(claudeAdapter.proof).toBeUndefined();
  await bench.run(claudeAdapter, {
    command,
    extras: { prefixArgs: [claudeProgram, "--fixture", claudeOutput] },
  });
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp path made by this test
  expect(existsSync(join(bench.dir, "agent-settings"))).toBe(false);
});

/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
it("an OpenCode agent can ask too: each run proves its limits, and the answer comes from a read-only Claude", async () => {
  const at = (name: string) => join(bench.dir, name);
  const linesOf = <T>(name: string) =>
    readFileSync(at(name), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as T);
  commitAll(bench.repo, { "package.json": JSON.stringify({ scripts: { check: "node check.mjs" } }) });
  writeFileSync(
    at("lead.json"),
    JSON.stringify([{ match: "A teammate stopped", answer: "Use blue.", log: at("lead.log") }]),
  );
  const claude = [claudeProgram, "--fixture", claudeOutput];
  // This one shows the sandbox the app insists on for whoever only reads.
  const reads = [
    claudeProgram,
    "--fixture",
    join(import.meta.dirname, "..", "review", "fixtures", "pass.jsonl"),
  ];
  const lead = [...reads, "--actions", at("lead.json"), "--record-args", at("lead-args.json")];
  const { id, status, reason } = await bench.run(adapter, {
    ...fake({
      say: "QUESTION TO LEAD: Which colour?",
      sayAnswered: "Done.\nNOTE TO TEAM: It is blue.",
      write: { "src/a.txt": "blue\n" },
      recordFile: at("opencode.log"),
    }),
    checks: {
      scratchDir: at("scratch"),
      lead: { command, extras: { prefixArgs: lead } },
      gate: { command, args: ["-e", "setInterval(() => {}, 1000)"], install: false },
      reviewer: { command, extras: { prefixArgs: claude } },
    },
  });
  expect([status, reason]).toEqual(["review", null]);
  const steps = linesOf<{ step: string; prompt?: string }>("opencode.log");
  expect(steps.filter(({ step }) => step === "config")).toHaveLength(2);
  const asked = steps.filter(({ step }) => step === "run").map(({ prompt }) => prompt);
  expect(asked).toHaveLength(2);
  expect(asked[0]).not.toContain("Use blue.");
  expect(asked[1]).toContain("Use blue.");
  const { planId } = getTask(bench.db, id)!;
  const said = planMessages(bench.db, planId!).map(({ kind }) => kind);
  expect(said).toEqual(["question", "answer", "note"]);

  for (const { cwd } of linesOf<{ cwd: string }>("lead.log")) expect(cwd).toContain(at("scratch"));
  const args = JSON.parse(readFileSync(at("lead-args.json"), "utf8")) as string[];
  expect(args[args.indexOf("--tools") + 1]).toBe("Read,Grep,Glob");
}, 60_000);

it("a tool of another company that is switched off while it waits for an answer does not run again", async () => {
  const at = (name: string) => join(bench.dir, name);
  const agents = await readyRegistry([adapter]);
  const answers = { match: "stopped", answer: "Use blue.", log: at("lead.log"), waitFor: at("go") };
  writeFileSync(at("lead.json"), JSON.stringify([answers]));
  const reviews = join(import.meta.dirname, "..", "review", "fixtures", "pass.jsonl");
  const lead = [claudeProgram, "--fixture", reviews, "--actions", at("lead.json")];
  const run = bench.run(adapter, {
    ...fake({ say: "QUESTION TO LEAD: Which colour?", sayAnswered: "Done.", recordFile: at("opencode.log") }),
    agents,
    checks: { scratchDir: at("scratch"), lead: { command, extras: { prefixArgs: lead } } },
  });
  while (!existsSync(at("lead.log"))) await wait(20);
  agents.setSwitch("opencode", false);
  writeFileSync(at("go"), "");
  expect(await run).toMatchObject({
    status: "blocked",
    reason: expect.stringMatching(/it is switched off, so no more code is sent/),
  });
  const steps = readFileSync(at("opencode.log"), "utf8").match(/"step":"run"/g);
  expect(steps).toHaveLength(1);
}, 60_000);

it("a tool of another company that is switched off during its proof is not started", async () => {
  const record = join(bench.dir, "opencode.log");
  const { proof } = adapter;
  const last = proof!.questions.at(-1)!;
  const check: typeof last.check = (...given) => {
    agents.setSwitch("opencode", false);
    return last.check(...given);
  };
  const questions = [...proof!.questions.slice(0, -1), { ...last, check }];
  const agents = await readyRegistry([{ ...adapter, proof: { ...proof!, questions } }]);
  const ended = await bench.run(adapter, { ...fake({ recordFile: record }), agents });
  expect(ended).toMatchObject({
    status: "blocked",
    reason: expect.stringMatching(/it is switched off, so no more code is sent/),
  });
  expect(readFileSync(record, "utf8")).not.toContain('"step":"run"');
});
/* eslint-enable security/detect-non-literal-fs-filename */
