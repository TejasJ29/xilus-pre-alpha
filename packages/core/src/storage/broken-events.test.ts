// Rows of the event log that something damaged. The app reads these types while it starts, so a damaged
// one must count as "nothing was noted" and never keep the app from starting.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { saveAgentSwitch, saveAgreedSwitch, savedChoices } from "./agent-switches.ts";
import { saveAgentsSetting, savedAgentsSetting } from "./agents-at-once.ts";
import { builderProcess, saveBuilderProcess } from "./builder-process.ts";
import { openDatabase, type Database } from "./db.ts";
import { saveEvent, type EventType } from "./events.ts";
import { tryMayStillRun } from "./tasks.ts";

let db: Database;
beforeEach(() => void (db = openDatabase(":memory:")));
afterEach(() => db.close());

const TASK = "task-1";
// Past saveEvent, which only writes whole objects.
const damaged = (type: EventType, payload: string, taskId: string | null = null) =>
  db
    .prepare("INSERT INTO events (timestamp, task_id, type, payload) VALUES ('x', ?, ?, ?)")
    .run(taskId, type, payload);

describe.each(["null", "5", '"text"', "true", "[]", "{}", '{"pid":', ""])("the payload %j", (payload) => {
  it("of a builder's process is no mark", () => {
    const mark = { pid: 50, from: 1, to: 2 };
    saveEvent(db, { type: "task_started", taskId: TASK });
    saveBuilderProcess(db, TASK, mark);
    expect(builderProcess(db, TASK)).toEqual(mark);
    // Not the one before it either: that run is over.
    damaged("builder_process", payload, TASK);
    expect(builderProcess(db, TASK)).toBeNull();
    // Asked for every task that waits, before anything else happens.
    expect(tryMayStillRun(db, TASK)).toBe(false);
  });

  it("of a new try says nothing about the builder of the one before", () => {
    saveBuilderProcess(db, TASK, { pid: 50, from: 1, to: 2 });
    damaged("task_started", payload, TASK);
    expect(builderProcess(db, TASK)).toBeNull();
  });

  it("of a switch is no choice", () => {
    saveAgentSwitch(db, "claude-opus", false);
    damaged("agent_switched", payload);
    saveAgreedSwitch(db, "opencode", "maker/a");
    damaged("agent_switched", payload);
    expect(Object.fromEntries(savedChoices(db))).toEqual({
      "claude-opus": { on: false, model: null },
      opencode: { on: true, model: "maker/a" },
    });
  });

  it("of the number of agents reads as never chosen", () => {
    saveAgentsSetting(db, 5);
    damaged("agents_at_once_set", payload);
    expect(savedAgentsSetting(db)).toBeNull();
  });
});
