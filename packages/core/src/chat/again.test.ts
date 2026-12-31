/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
// A chat answer or a plan whose run failed is asked for again by itself, a limited number of times.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readyRegistry } from "../agents/test-helpers.ts";
import { runPlanning } from "../plan/run-planning.ts";
import { listEvents } from "../storage/events.ts";
import type { ChatResult } from "./chat-runner.ts";
import { createChatFixture, settled } from "./test-helpers.ts";

const fake = fileURLToPath(new URL("../runner/fixtures/fake-claude.mjs", import.meta.url));
let f: ReturnType<typeof createChatFixture>;
beforeEach(() => (f = createChatFixture({ again: [10, 10] })));
afterEach(async () => {
  await f.runner.stopRunning();
  f.cleanUp();
});

const idOf = (result: ChatResult) => (result.ok ? result.chatId : "");
const firstRunFails = () =>
  writeFileSync(
    f.files.actions,
    JSON.stringify([
      { match: [], once: join(f.dir, "failed"), exit: 1, log: f.files.log },
      { match: [], log: f.files.log },
    ]),
  );

it("a chat question is asked again, and is there only once", async () => {
  firstRunFails();
  const id = idOf(f.runner.start("hi"));
  const chat = await settled(f.runner, id);
  expect(chat.turns).toMatchObject([{ text: "hi", answer: "hello there" }]);
  expect(f.runs()).toHaveLength(2);
  expect(listEvents(f.db, { type: "user_prompt" })).toHaveLength(1);
});

it("gives up after its tries and says why", async () => {
  f.fake({ args: ["--exit", "1"] });
  const chat = await settled(f.runner, idOf(f.runner.start("hi")));
  expect(chat.turns[0]).toMatchObject({ state: "failed", reason: "the agent did not finish cleanly" });
  expect(f.runs()).toHaveLength(3);
});

it("the Lead is asked for the plan again", async () => {
  const task = { id: "t1", goal: "Do it", allowed_files: ["a.ts"], acceptance_test: "npm test" };
  const rest = { dependencies: [], role: "backend", assigned_agent: "claude-sonnet", assignment_reason: "x" };
  const answer = JSON.stringify({ tasks: [{ ...task, ...rest }] });
  const lines = [
    { type: "system", subtype: "init", tools: ["Read", "Grep", "Glob"], mcp_servers: [] },
    { type: "result", subtype: "success", is_error: false, result: answer },
  ];
  writeFileSync(join(f.dir, "lead.jsonl"), lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
  writeFileSync(
    join(f.dir, "lead.json"),
    JSON.stringify([
      { match: [], once: join(f.dir, "crashed"), exit: 1, log: join(f.dir, "lead.log") },
      { match: [], log: join(f.dir, "lead.log") },
    ]),
  );
  const offer = (await readyRegistry()).offer();
  const input = { goal: "Add it", projectDir: f.dir, model: "opus", template: "web-dev" };
  const plan = await runPlanning(f.db, input, offer, process.execPath, {
    prefixArgs: [fake, "--fixture", join(f.dir, "lead.jsonl"), "--actions", join(f.dir, "lead.json")],
    again: [10],
  });
  expect(plan).toMatchObject({ status: "proposed", error: null });
  expect(readFileSync(join(f.dir, "lead.log"), "utf8").trim().split("\n")).toHaveLength(2);
});
