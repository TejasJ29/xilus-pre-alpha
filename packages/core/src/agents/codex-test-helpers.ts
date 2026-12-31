// Only for tests: a pretend Codex. The bench that runs a task with it is in opencode-test-helpers.ts.
import { fileURLToPath } from "node:url";

// What the pretend Codex does; see fixtures/fake-codex.mjs. The steps are the methods the app calls, such as
// "thread/start".
export type FakeCodex = {
  // Changes the answer to a step; {error} makes it an error.
  answers?: Record<string, Record<string, unknown>>;
  layers?: object[]; // more settings, as a company or the computer can set them
  // What it prints once it has the task: a line as it is, {call: [tool, input]} to ask the app for a tool and
  // wait for the answer, {long: n} for a line of n characters, {many: [n, line]}, or
  // {together: [line, line]} for lines that arrive in one piece.
  lines?: unknown[];
  models?: object[];
  login?: string; // what it says about the sign-in, on stderr
  hang?: string; // the step it never answers, or "end": the run goes on when the app has hung up
  exit?: number; // of the run
  stderr?: string; // printed at the end of the run
  remoteControl?: string; // what it says about being controlled from elsewhere
  recordFile?: string; // gets one JSON line for each time it ran to its end
};

export const fakeCodexArgs = (does: FakeCodex = {}) => [
  fileURLToPath(new URL("./fixtures/fake-codex.mjs", import.meta.url)),
  JSON.stringify(does),
];
