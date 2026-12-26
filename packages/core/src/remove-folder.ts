// Removes a folder with all that is in it (or one file), and waits for programs that are just ending.
import { rmSync } from "node:fs";

// Windows does not remove a folder that a program works in, and lets go of it only a moment after the
// program has ended. These are the errors that can go away by themselves.
const MAY_PASS = new Set(["EBUSY", "EPERM", "ENOTEMPTY", "EMFILE", "ENFILE"]);

// Without giving other code a turn: the callers rely on nothing else happening in between.
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Tries again after 0.1 seconds, then after 0.2 and so on: 5 tries more take 1.5 seconds, 10 take 5.5.
// rmSync has an option for that (maxRetries), but Node 22 ignores it for an empty folder that is in use.
// A link is removed itself, never what it points to. Throws if the folder cannot be removed.
export function removeFolder(folder: string, triesMore = 10): void {
  for (let tried = 1; ; tried++) {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the callers only pass folders the app made
      rmSync(folder, { recursive: true, force: true });
      return;
    } catch (err) {
      if (tried > triesMore || !MAY_PASS.has((err as NodeJS.ErrnoException).code ?? "")) throw err;
      pause(tried * 100);
    }
  }
}
