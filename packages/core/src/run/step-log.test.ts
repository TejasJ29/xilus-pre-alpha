import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { openDatabase, type Database } from "../storage/db.ts";
import { saveEvent, type EventType } from "../storage/events.ts";
import { changeTaskStatus, createTask, recordTaskStarted, setTaskWorkspace } from "../storage/tasks.ts";
import { readStepLog } from "./step-log.ts";

let db: Database;
let taskId: string;
let folder: string;
beforeEach(() => {
  db = openDatabase(":memory:");
  const task = { goal: "Make the menu", allowedFiles: ["a"], acceptanceTest: "t", assignedAgent: "opus" };
  taskId = createTask(db, task).id;
  folder = resolve("/work", taskId);
  changeTaskStatus(db, taskId, "claimed");
  setTaskWorkspace(db, taskId, { branch: `task/${taskId}`, worktreePath: folder });
  recordTaskStarted(db, taskId, {});
});
afterEach(() => db.close());

const save = (type: EventType, payload: Record<string, unknown>, agentId: string | null = "opus") =>
  saveEvent(db, { type, taskId, agentId, payload });
const tool = (name: string, input: Record<string, unknown>) => save("tool_called", { tool: name, input });
const lines = () =>
  readStepLog(db, taskId)!.lines.map(({ kind, file, text }) => ({
    kind,
    ...(file === undefined ? {} : { file }),
    ...(text === undefined ? {} : { text }),
  }));

it("tells what the agent said and did, and what became of it, in order", () => {
  save("agent_message", { text: "I read the page first." });
  tool("Read", { file_path: resolve(folder, "pages/menu.html") });
  tool("Grep", { pattern: "price" });
  tool("Write", { file_path: resolve(folder, "pages/menu.html"), content: "<h1>Hidden words</h1>" });
  save("file_changed", { path: resolve(folder, "pages/menu.html"), tool: "Write" });
  save("error", { kind: "tool", message: "The file is not there." });
  save("gate_result", { passed: false, exitCode: 1 }, null);
  save("gate_result", { passed: false, exitCode: null }, null);
  save("gate_result", { passed: true }, null);
  save("review_result", { passed: true, verdict: "pass" }, null);
  save("review_result", { passed: false, reason: "went back" }, null);
  expect(lines()).toEqual([
    { kind: "started" },
    { kind: "says", text: "I read the page first." },
    { kind: "reads", file: "pages/menu.html" },
    { kind: "searches", text: "price" },
    { kind: "writes", file: "pages/menu.html" },
    { kind: "failed" },
    { kind: "checks-refused" },
    { kind: "checks-unfinished" },
    { kind: "checks-passed" },
    { kind: "review-passed" },
  ]);
});

it("never passes on what was written, or a place outside the project", () => {
  tool("Write", { file_path: resolve("/home/me/secret.txt"), content: "Hidden words" });
  tool("Read", { file_path: resolve(folder, "../other/x.txt") });
  tool("Bash", { command: "Hidden words" });
  expect(lines().slice(1)).toEqual([{ kind: "writes" }, { kind: "reads" }, { kind: "other", text: "Bash" }]);
});

it("knows the files of an earlier try, which had a folder of its own", () => {
  tool("Read", { file_path: resolve(folder, "a.js") });
  setTaskWorkspace(db, taskId, { branch: "task/2", worktreePath: `${folder}-2` });
  tool("Read", { file_path: resolve(`${folder}-2`, "b.js") });
  tool("Read", { file_path: resolve(`${folder}-other`, "c.js") });
  tool("Read", { file_path: resolve(folder, "../someone-else/d.js") });
  expect(lines().map(({ file }) => file)).toEqual([undefined, "a.js", "b.js", undefined, undefined]);
});

it("passes on no message of an error, and no pattern with a place on this computer", () => {
  save("error", { kind: "tool", message: "Not found in /home/me/private. String: Hidden words" });
  for (const pattern of ["/home/me/private/*", "C:\\Users\\me\\*", "~/private/*"]) tool("Glob", { pattern });
  expect(JSON.stringify(lines())).not.toMatch(/private|Users|Hidden/);
});

it("leaves out the reviewer, the Lead and others who write under the same step", () => {
  for (const who of ["reviewer", "lead", "teammate", null]) {
    save("agent_message", { text: "Not the builder." }, who);
  }
  expect(lines()).toEqual([{ kind: "started" }]);
});

it("keeps what an earlier agent of the step did", () => {
  save("agent_message", { text: "By the first one." });
  save("agent_changed", { from: "opus", to: "codex" }, null);
  db.prepare("UPDATE tasks SET assigned_agent = 'codex' WHERE id = ?").run(taskId);
  save("agent_message", { text: "By the second one." }, "codex");
  expect(lines().map(({ text }) => text)).toEqual([undefined, "By the first one.", "By the second one."]);
});

it("gives the newest first, page by page, and loses none", () => {
  for (let i = 0; i < 7; i++) save("agent_message", { text: `${i}` });
  const seen: (string | undefined)[] = [];
  let before: number | undefined;
  for (let page = 0; page < 9; page++) {
    const log = readStepLog(db, taskId, { before, limit: 3 })!;
    seen.unshift(...log.lines.map(({ text }) => text));
    if (log.before === null) break;
    before = log.before;
  }
  expect(seen).toEqual([undefined, "0", "1", "2", "3", "4", "5", "6"]);
});

it("copes with odd words, and knows no step that is not there", () => {
  save("agent_message", { text: `a\u202eb${"😀".repeat(3000)}` });
  save("agent_message", { text: "  " });
  save("agent_message", { text: 7 });
  const [, said, ...rest] = lines();
  expect(rest).toEqual([]);
  expect(said?.text).toMatch(/^ab(?:😀)+…$/u);
  expect(readStepLog(db, "nothing")).toBeNull();
});
