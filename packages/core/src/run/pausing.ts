// The pause when the user's Claude allowance runs low (storage/allowance.ts says when). Here: the one
// gate that every agent run of a task or plan check passes right before it starts, what the pause is
// called in words, and a watch that says when it begins and ends.
import { allowancePause, onAllowance, type AllowancePause } from "../storage/allowance.ts";
import type { Database } from "../storage/db.ts";
import { type GoOnWith, type TaskPause } from "../storage/pauses.ts";
import { shortReason } from "./findings.ts";

// "2026-12-23 21:00 UTC". A screen can show the user's own time from the pause's `until`.
function shortUtc(iso: string): string {
  const time = Date.parse(iso);
  return Number.isNaN(time)
    ? "an unknown time"
    : `${new Date(time).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export function pauseText({ window, percent, limit, until }: AllowancePause): string {
  const name = window === "five_hour" ? "5-hour" : "weekly";
  // Below the user's limit there is only a pause if Claude itself refused.
  const byLimit = percent !== null && limit !== null && percent >= limit;
  const what = byLimit
    ? `${Math.floor(percent)}% of your ${name} Claude allowance is used`
    : `Claude refused to go on, because your ${name} limit is reached`;
  return `paused: ${what}; it starts anew at ${shortUtc(until)}`;
}

// Thrown instead of starting an agent, or when a run failed because of the pause. The work is no
// failure: the task is blocked with everything it needs to go on later.
export class AllowancePaused extends Error {
  readonly pause: TaskPause;
  constructor(pause: AllowancePause, goOnWith: GoOnWith, unproven = false) {
    super(pauseText(pause));
    this.pause = { ...pause, goOnWith, unproven };
  }
}

export type PauseNow = () => AllowancePause | null;

// The gate. Call it with nothing to wait for between it and the start of the agent.
export function passGate(pauseNow: PauseNow, goOnWith: GoOnWith): void {
  const pause = pauseNow();
  if (pause !== null) throw new AllowancePaused(pause, goOnWith);
}

export type PauseWatch = {
  now: PauseNow;
  // The user pressed Continue: no more waiting after the reset.
  letGo: () => void;
  close: () => void;
};

// So that a computer that slept is noticed soon, and no timer is ever too long for setTimeout.
const LOOK_AGAIN_MS = 60_000;
// Work goes on a little after the reset: this computer's clock can be fast, and Claude would refuse. It
// also means that odd times, a few seconds away again and again, cannot make a fast loop of starts. Only
// tests change this.
export const START_AFTER = { ms: 60_000 };

// `onLook` is called soon after every change, and when the pause may be over.
export function createPauseWatch(db: Database, onLook: (pause: AllowancePause | null) => void): PauseWatch {
  let last: AllowancePause | null = null; // null: over, and work may start
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isPlanned = false;
  let closed = false;

  function now(): AllowancePause | null {
    const pause = allowancePause(db);
    if (pause !== null) return (last = pause);
    if (last === null) return null;
    const reset = Date.parse(last.until);
    const start = reset + START_AFTER.ms;
    // Still in the future: the user ended the pause, so nothing has to wait.
    if (reset > Date.now() || start <= Date.now()) last = null;
    return last === null ? null : { ...last, until: new Date(start).toISOString() };
  }

  function lookAgain(ms: number): void {
    clearTimeout(timer);
    if (closed) return;
    timer = setTimeout(look, ms < LOOK_AGAIN_MS ? Math.max(ms, 50) : LOOK_AGAIN_MS);
    timer.unref(); // waiting for the allowance must not keep the app alive
  }
  // A little after the end, because a timer can be early.
  const lookAtEnd = ({ until }: AllowancePause) => lookAgain(Date.parse(until) - Date.now() + 50);

  function look(): void {
    isPlanned = false;
    if (closed) return;
    clearTimeout(timer);
    try {
      const pause = now();
      if (pause !== null) lookAtEnd(pause);
      onLook(pause);
    } catch (err) {
      // For example the database was busy: look again later, or nothing would ever go on.
      console.error(`could not act on the allowance: ${shortReason(err)}`);
      lookAgain(LOOK_AGAIN_MS);
    }
  }

  // Not at once: this is called while a run handles its own output, and that run may have to be stopped.
  const stopListening = onAllowance(db, () => {
    if (isPlanned) return;
    isPlanned = true;
    setImmediate(look);
  });
  const already = now();
  if (already !== null) lookAtEnd(already);
  return {
    now,
    letGo: () => (last = null),
    close() {
      closed = true;
      stopListening();
      clearTimeout(timer);
    },
  };
}
