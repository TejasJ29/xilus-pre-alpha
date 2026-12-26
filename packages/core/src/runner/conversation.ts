// Keeps a conversation with a program that asks and answers on its input and output (see Conversation in
// agents/adapter.ts). Closing its input is how it learns that the conversation is over.
import { setImmediate as nextTurn } from "node:timers/promises";
import type { Conversation, Reply } from "../agents/adapter.ts";
import type { DoFileWork } from "./file-tools.ts";

export type HeldConversation = {
  hear: (line: Record<string, unknown>) => void;
  // After this nothing is sent any more, and no file is read or changed for the program.
  hangUp: () => void;
};

type Out = { write: (text: string) => void; end: () => void };

const NO_FILES: DoFileWork = () => Promise.resolve({ ok: false, text: "There are no files here." });

// More calls than a builder needs at once. Without a limit one answer of an AI could keep the app busy for long.
const MAX_WAITING = 200;

export type ConversationRules = {
  whyNotNow?: () => string | null; // asked right before the task is sent: why it may not begin any more
  // The conversation was ended because of something that must not be. Called once at most.
  onRefusal?: (reason: string) => void;
};

export function holdConversation(
  { opening, next }: Conversation,
  out: Out,
  doFileWork: DoFileWork = NO_FILES,
  { whyNotNow, onRefusal }: ConversationRules = {},
): HeldConversation {
  let isOver = false;
  // One after the other: a program may ask for many files at once, also for the same one.
  let workBefore: Promise<void> = Promise.resolve();
  let waiting = 0; // calls without an answer, with the one that is being done

  function hangUp(): void {
    if (isOver) return;
    isOver = true;
    out.end();
  }

  function send(messages: object[]): void {
    for (const message of messages) if (!isOver) out.write(`${JSON.stringify(message)}\n`);
  }

  async function doWork({ answer, ...asked }: NonNullable<Reply["work"]>): Promise<void> {
    // The rest of the app goes first: also a Stop, which must not wait for a long row of calls.
    await nextTurn();
    if (isOver) return;
    const result = await doFileWork(asked);
    waiting--;
    send([answer(result)]);
  }

  function problemWith({ refusal, work, isOver: isDone, givesTask }: Reply): string | null {
    if (refusal !== undefined) return refusal;
    if (work !== undefined && waiting >= MAX_WAITING) {
      return `the builder asked for more than ${MAX_WAITING} files at once`;
    }
    if (isDone === true && waiting > 0) {
      return "the builder ended before it had got all the files it asked for";
    }
    return givesTask === true ? (whyNotNow?.() ?? null) : null;
  }

  function hear(line: Record<string, unknown>): void {
    if (isOver) return;
    try {
      const reply = next(line);
      const problem = problemWith(reply);
      if (problem !== null) {
        hangUp();
        onRefusal?.(problem);
        return;
      }
      const { send: messages = [], work, isOver: isDone } = reply;
      send(messages);
      if (isDone === true) hangUp();
      else if (work !== undefined) {
        waiting++;
        workBefore = workBefore.then(() => doWork(work)).catch(hangUp);
      }
    } catch {
      hangUp(); // the run then has no good end; the error may quote the output
    }
  }

  send(opening);
  return { hear, hangUp };
}
