// A number of places, such as "1 gate at a time". For the agents it can change at any time
// (agent-count.ts). Who waits, waits in order, and goes before any new work.
import type { BuildControl } from "./build-task.ts";

//
// Known limit: a place is given back when its job ends, also when something that job started could not
// be shown to be gone. More programs than places can then be alive for a while. Holding the place
// would be worse: after a few such cases the app would never start anything again. The task itself is
// blocked and starts nothing more (check-work.ts).
export type Places = {
  full: () => boolean;
  hasWaiting: () => boolean;
  used: () => number;
  // Takes a place if one is free. The caller must release it.
  tryTake: () => boolean;
  release: () => void;
  // Waits for a place, does the work and gives the place back. Undefined, with nothing done, if the
  // job was stopped before it got one.
  use: <T>(control: BuildControl, work: () => Promise<T>) => Promise<T | undefined>;
  // Asks how many places there are now, and gives new ones to those who wait. When there are fewer than
  // are in use, everybody keeps theirs, and nobody gets one until enough have been given back.
  look: () => void;
};

// `max` gets how many are in use. It is only asked in `look` and when a place is given back: in between
// the number stands still, so that a place that was free a moment ago still is.
// `onFree` is called when a place becomes free and nobody waits for it.
export function createPlaces(max: (used: number) => number, onFree: () => void = () => {}): Places {
  let used = 0;
  let room = max(used);
  const waiting: ((gotOne: boolean) => void)[] = [];

  const full = () => used >= room;

  function tryTake(): boolean {
    if (full()) return false;
    used += 1;
    return true;
  }

  function look(): void {
    room = max(used);
    while (waiting.length > 0 && tryTake()) waiting.shift()!(true);
  }

  function release(): void {
    used -= 1;
    look();
    if (!full()) onFree();
  }

  function wait(control: BuildControl): Promise<boolean> {
    return new Promise((resolve) => {
      waiting.push(resolve);
      control.stopAgent = () => {
        const index = waiting.indexOf(resolve);
        if (index === -1) return; // it just got its place; `use` sees the stop
        waiting.splice(index, 1);
        resolve(false);
      };
    });
  }

  async function use<T>(control: BuildControl, work: () => Promise<T>): Promise<T | undefined> {
    if (control.stopped) return undefined;
    if (!tryTake() && !(await wait(control))) return undefined;
    control.stopAgent = () => {};
    try {
      return control.stopped ? undefined : await work();
    } finally {
      release();
    }
  }

  return { full, hasWaiting: () => waiting.length > 0, used: () => used, tryTake, release, use, look };
}
