import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { saveAgentSwitch, saveAgreedSwitch, savedChoices } from "./agent-switches.ts";
import { openDatabase } from "./db.ts";

describe("agent switches", () => {
  it("keeps the newest choice for each agent after the database is opened again", () => {
    const dir = mkdtempSync(join(tmpdir(), "switches-"));
    const file = join(dir, "app.db");
    let db = openDatabase(file);
    expect([...savedChoices(db)]).toEqual([]);
    saveAgentSwitch(db, "claude-opus", false);
    saveAgentSwitch(db, "claude-haiku", false);
    saveAgentSwitch(db, "claude-haiku", true);
    saveAgreedSwitch(db, "opencode", "maker/a");
    saveAgreedSwitch(db, "opencode", "maker/b");
    saveAgentSwitch(db, "opencode", false);
    db.close();

    db = openDatabase(file);
    expect(Object.fromEntries(savedChoices(db))).toEqual({
      "claude-opus": { on: false, model: null },
      "claude-haiku": { on: true, model: null },
      opencode: { on: false, model: "maker/b" }, // the last model the user agreed to
    });
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
