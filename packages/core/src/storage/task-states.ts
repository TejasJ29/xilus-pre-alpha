// The task state rules from SPEC section 4, as plain data and one pure function.
//
//   todo -> claimed -> working <-> review -> done
//   blocked:   reachable from any active state, returns to the state it came from. One exception:
//              work blocked during its checks ('review') may also go to 'claimed', for a new try.
//   cancelled: reachable from any state except done; final

export const TASK_STATUSES = [
  "todo",
  "claimed",
  "working",
  "review",
  "done",
  "blocked",
  "cancelled",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

// A failed review sends work back to the same agent this many times.
// The next failure moves the task to blocked for the user to decide.
export const MAX_FIX_ROUNDS = 3;

// The normal forward path, plus review -> working for a failed review or work the user sent back.
// done, blocked and cancelled have no entry: they are handled in checkTransition.
const NEXT = new Map<TaskStatus, readonly TaskStatus[]>([
  ["todo", ["claimed"]],
  ["claimed", ["working"]],
  ["working", ["review"]],
  ["review", ["done", "working"]],
]);

const ACTIVE: readonly TaskStatus[] = ["todo", "claimed", "working", "review"];

export type TransitionCheck = { ok: true } | { ok: false; reason: string };

// statusBeforeBlock: for a blocked task, the state it was in before.
export function checkTransition(
  from: TaskStatus,
  to: TaskStatus,
  statusBeforeBlock: TaskStatus | null,
): TransitionCheck {
  if (from === "cancelled") return { ok: false, reason: "a cancelled task is final" };
  if (from === "done") return { ok: false, reason: "a done task cannot change state" };
  if (to === "cancelled") return { ok: true };
  if (to === "blocked") {
    return ACTIVE.includes(from) ? { ok: true } : { ok: false, reason: `cannot block a ${from} task` };
  }
  if (from === "blocked") {
    // A new try of work that did not get through its checks starts over, so it is claimed again.
    const newTry = statusBeforeBlock === "review" && to === "claimed";
    return to === statusBeforeBlock || newTry
      ? { ok: true }
      : {
          ok: false,
          reason: `a blocked task can only return to ${String(statusBeforeBlock)} (or be cancelled)`,
        };
  }
  return (NEXT.get(from) ?? []).includes(to)
    ? { ok: true }
    : { ok: false, reason: `${from} -> ${to} is not allowed` };
}
