import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { LastStep } from "../storage/activity.ts";
import { openDatabase } from "../storage/db.ts";
import { saveEvent } from "../storage/events.ts";
import { changeTaskStatus, createTask, recordTaskStarted, setTaskWorkspace } from "../storage/tasks.ts";
import { activityOf, listActivity } from "./activity.ts";

const folder = resolve("/work/menu");
const at = "2026-06-10T12:00:00.000Z";
const step = (type: LastStep["type"], payload: LastStep["payload"]): LastStep => ({
  taskId: "menu",
  folder,
  type,
  payload,
  at,
});
const called = (tool: unknown, input: unknown = {}) => activityOf(step("tool_called", { tool, input }));
const changed = (path: unknown) => activityOf(step("file_changed", { path, tool: "Write" }));

describe("what an agent does now", () => {
  it("knows the tools of every builder", () => {
    const file = resolve(folder, "pages/menu.html");
    const claude = called("Read", { file_path: file });
    expect(claude).toEqual({ taskId: "menu", kind: "reads", file: "menu.html", at });
    expect(called("read", { filePath: file })).toEqual(claude); // OpenCode
    expect(called("read_file", { path: "pages/menu.html" })).toEqual(claude); // Codex
    expect(called("Edit", { file_path: file })).toMatchObject({ kind: "writes", file: "menu.html" });
    expect(called("NotebookEdit", { notebook_path: file })).toMatchObject({ kind: "writes" });
    expect(called("write_file", { path: "pages/menu.html" })).toMatchObject({ kind: "writes" });
    expect(called("Grep", { pattern: "price" })).toMatchObject({ kind: "searches" });
    expect(called("list_files", { folder: "pages" })).toMatchObject({ kind: "looks" });
    expect(changed(file)).toEqual({ taskId: "menu", kind: "writes", file: "menu.html", at });
    expect(activityOf(step("agent_message", { text: "I will begin" }))).toMatchObject({ kind: "thinks" });
  });

  it("says nothing when nobody knows", () => {
    expect(activityOf(step("task_started", {}))).toBeNull();
    expect(activityOf(step("usage_recorded", {}))).toBeNull();
    for (const tool of ["Bash", "constructor", "", 7, null, undefined]) expect(called(tool)).toBeNull();
  });

  it("never passes on what the agent looks for, writes, says or runs", () => {
    const secret = "the secret text";
    const all = [
      called("Grep", { pattern: secret, path: resolve(folder, secret) }),
      called("Glob", { pattern: secret }),
      called("search_text", { text: secret, folder: secret }),
      called("Write", { file_path: resolve(folder, "a.txt"), content: secret }),
      called("Edit", { file_path: resolve(folder, "a.txt"), old_string: secret, new_string: secret }),
      activityOf(step("agent_message", { text: secret })),
    ];
    expect(all).not.toContain(null);
    expect(JSON.stringify(all)).not.toContain(secret);
  });

  it("names only files of the project", () => {
    for (const path of ["/etc/passwd", "../other/a.txt", folder, `${folder}-2/a.txt`, "a\0b", "", 5, null]) {
      expect(called("Read", { file_path: path }), String(path)).toEqual({
        taskId: "menu",
        kind: "reads",
        at,
      });
      expect(changed(path), String(path)).toEqual({ taskId: "menu", kind: "writes", at });
    }
    expect(called("Read", null)).toEqual({ taskId: "menu", kind: "reads", at });
    expect(activityOf({ ...step("file_changed", { path: "a.txt" }), folder: null })).not.toHaveProperty(
      "file",
    );
  });

  it("makes a long name short, keeps its end, and drops signs that nobody sees", () => {
    const long = `${"very-".repeat(20)}long.test.ts`;
    const { file } = changed(long)!;
    expect(file).toBe("very-very-ver…ng.test.ts");
    expect(changed("menu\u202E\u200B.html")).toMatchObject({ file: "menu.html" });
    expect(changed("\u200B")).not.toHaveProperty("file");
  });
});

it("lists the running steps of which something is known", () => {
  const db = openDatabase(":memory:");
  const make = () => {
    const task = createTask(db, {
      goal: "g",
      allowedFiles: ["a"],
      acceptanceTest: "t",
      assignedAgent: "opus",
    });
    changeTaskStatus(db, task.id, "claimed");
    setTaskWorkspace(db, task.id, { branch: "b", worktreePath: resolve("/work", task.id) });
    recordTaskStarted(db, task.id, {});
    return task.id;
  };
  const [busy] = [make(), make()];
  const path = resolve("/work", busy, "index.html");
  saveEvent(db, { type: "file_changed", agentId: "opus", taskId: busy, payload: { path, tool: "Edit" } });
  expect(listActivity(db)).toMatchObject([{ taskId: busy, kind: "writes", file: "index.html" }]);
  db.close();
});
