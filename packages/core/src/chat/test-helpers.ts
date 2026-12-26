// A chat runner that runs fake-claude.mjs instead of Claude, for the chat tests.
/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this helper */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase, type Database } from "../storage/db.ts";
import { createChatRunner, type ChatConfig, type ChatRunner } from "./chat-runner.ts";
import { removeFolder } from "../remove-folder.ts";

const FAKE = join(import.meta.dirname, "..", "runner", "fixtures", "fake-claude.mjs");
const TMP = join(import.meta.dirname, "..", "..", "..", "..", ".tmp");
const SESSION = "55555555-5555-4555-8555-555555555555";

export const initLine = (extra: Record<string, unknown> = {}) => ({
  type: "system",
  subtype: "init",
  tools: [],
  mcp_servers: [],
  session_id: SESSION,
  ...extra,
});
export const textLine = (text: string) => ({
  type: "assistant",
  message: { content: [{ type: "text", text }] },
});
export const resultLine = (result: string, extra: Record<string, unknown> = {}) => ({
  type: "result",
  subtype: "success",
  is_error: false,
  result,
  session_id: SESSION,
  ...extra,
});

export type FakeSetup = {
  lines?: object[]; // what the fake prints; default: a clean run that answers "hello there"
  args?: string[]; // options of fake-claude.mjs
};

export function createChatFixture(config: Partial<ChatConfig> = {}) {
  mkdirSync(TMP, { recursive: true });
  const dir = mkdtempSync(join(TMP, "chat-"));
  const chatsDir = join(dir, "chat");
  const files = {
    fixture: join(dir, "run.jsonl"),
    args: join(dir, "args.json"),
    stdin: join(dir, "stdin.txt"),
    log: join(dir, "log.jsonl"),
    actions: join(dir, "actions.json"),
    child: join(dir, "child.pid"),
  };
  writeFileSync(files.actions, JSON.stringify([{ match: [], log: files.log }]));
  const prefixArgs: string[] = [];

  // Changes what the next run does. The array is shared with the runner, so it can change later.
  function fake({ lines, args = [] }: FakeSetup = {}): void {
    const events = lines ?? [initLine(), textLine("hello there"), resultLine("hello there")];
    writeFileSync(files.fixture, events.map((line) => JSON.stringify(line)).join("\n") + "\n");
    prefixArgs.length = 0;
    prefixArgs.push(FAKE, "--fixture", files.fixture, "--delay", "0", "--record-args", files.args);
    prefixArgs.push("--record-stdin", files.stdin, "--actions", files.actions, ...args);
  }
  fake();

  const db = openDatabase(":memory:");
  const makeRunner = (database: Database = db) =>
    createChatRunner(database, {
      chatsDir,
      command: process.execPath,
      extras: { prefixArgs },
      ...config,
    });

  return {
    db,
    dir,
    chatsDir,
    files,
    fake,
    runner: makeRunner(),
    makeRunner,
    // Every run so far: the folder it ran in and the prompt it got.
    runs: () =>
      readFileSync(files.log, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { cwd: string; prompt: string }),
    cleanUp: () => removeFolder(dir),
  };
}

// Waits until the chat is no longer answering.
export async function settled(runner: Pick<ChatRunner, "get">, chatId: string) {
  for (let i = 0; i < 1000; i++) {
    const chat = runner.get(chatId);
    if (chat !== null && chat.state !== "answering") return chat;
    await new Promise((done) => setTimeout(done, 10));
  }
  throw new Error("the chat never finished");
}
