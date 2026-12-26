// The plan area under the prompt: a shimmer placeholder while planning, then the proposed tasks or the error.
import type { PlanView } from "../plans.ts";
import { CopyButton } from "./CopyButton.tsx";
import { clipboardJson, planPill, safeText } from "./helpers.ts";
import { Pill } from "./Pill.tsx";
import { enter, panel } from "./styles.ts";
import { TaskCard } from "./TaskCard.tsx";

const shimmerBar =
  "h-3 rounded bg-zinc-800 bg-linear-to-r from-zinc-800 via-zinc-700/70 to-zinc-800 bg-size-[200%_100%] motion-safe:animate-shimmer";

// Three grey task-card shapes. Hidden from screen readers: the status line already says "planning".
function PlanSkeleton() {
  return (
    <div aria-hidden="true" className="grid gap-3 md:grid-cols-2">
      {[0, 1, 2].map((i) => (
        <div key={i} className="space-y-3 rounded-xl border border-white/[0.08] p-4">
          <div className={`${shimmerBar} w-1/4`} />
          <div className={`${shimmerBar} w-full`} />
          <div className={`${shimmerBar} w-2/3`} />
        </div>
      ))}
    </div>
  );
}

export function PlanCard({ plan, busy }: { plan: PlanView | null; busy: boolean }) {
  if (plan === null && !busy) return null;
  // While a goal is being sent or planned, show the placeholder instead of any older plan.
  const pill = planPill(busy ? "planning" : (plan?.status ?? "planning"));
  const tasks = busy ? null : (plan?.tasks ?? null);

  return (
    <section aria-labelledby="plan-heading" className={`${panel} ${enter} p-5`}>
      <header className="mb-4 flex flex-wrap items-center gap-3">
        <h2 id="plan-heading" className="text-base font-semibold text-zinc-100">
          Plan
        </h2>
        <Pill tone={pill.tone} dot pulse={pill.pulse}>
          {pill.label}
        </Pill>
        {tasks !== null && (
          <span className="text-sm text-zinc-400 tabular-nums">
            {tasks.length} {tasks.length === 1 ? "task" : "tasks"}
          </span>
        )}
        {!busy && plan !== null && (
          <div className="ml-auto">
            <CopyButton text={() => clipboardJson(plan)} label="Copy plan JSON" />
          </div>
        )}
      </header>

      {busy && <PlanSkeleton />}

      {!busy && plan?.status === "failed" && plan.error !== null && (
        <div
          role="alert"
          className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200"
        >
          <p className="mb-1 font-medium text-rose-300">The plan could not be made</p>
          <p className="break-words whitespace-pre-wrap">{safeText(plan.error, 2000)}</p>
        </div>
      )}

      {tasks !== null && (
        <ul className="grid gap-3 md:grid-cols-2">
          {tasks.map((task, i) => (
            <li key={`${i}:${task.id}`} className={enter}>
              <TaskCard task={task} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
