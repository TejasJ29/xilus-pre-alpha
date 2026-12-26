// Separate file because it replaces killTree for the whole file;
// run-agent.test.ts needs the real one to prove child processes are killed.
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { openDatabase, type Database } from "../storage/db.ts";
import { listEvents } from "../storage/events.ts";
import { runAgent } from "./run-agent.ts";

// killTree still really kills (so no process is left behind), but reports
// failure, like taskkill returning an error. The output contains a fake secret.
vi.mock("../process-tree.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../process-tree.ts")>();
  return {
    ...real,
    killTree: vi.fn((pid: number) => {
      real.killTree(pid);
      return { status: 1, output: "ERROR: access denied, token=abc123secret" };
    }),
  };
});

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

let db: Database;
afterEach(() => db?.close());

it("reports a failed kill instead of claiming a clean stop", async () => {
  db = openDatabase(":memory:");
  const run = runAgent(
    db,
    { taskId: "t1", agentId: "a1", prompt: "hi", cwd: process.cwd() },
    process.execPath,
    { prefixArgs: [fixture("fake-claude.mjs"), "--fixture", fixture("real-read.jsonl"), "--hang"] },
  );

  run.stop();
  const result = await run.done;
  expect(result.stopped).toBe(true);

  const events = listEvents(db, { taskId: "t1" });
  const stoppedEvent = events.find((e) => e.payload.kind === "stopped");
  expect(stoppedEvent?.payload).toMatchObject({ kind: "stopped", killFailed: true });
  // The kill output is cleaned like any other text in the log.
  expect(String(stoppedEvent?.payload.output)).not.toContain("abc123secret");
  // A stop is not also logged as a crash.
  expect(events.filter((e) => e.payload.kind === "process")).toHaveLength(0);
});
