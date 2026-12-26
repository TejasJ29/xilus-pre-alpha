// One task of a proposed plan. Click the card (or focus its header and press Enter/Space) to see
// why this agent was picked and the full acceptance test. All plan text is untrusted: safeText + React text.
import { useId, useState, type MouseEvent } from "react";
import type { PlanTaskView } from "../plans.ts";
import { CopyButton } from "./CopyButton.tsx";
import { Expandable } from "./Expandable.tsx";
import { agentTone, clipboardText, safeText } from "./helpers.ts";
import { Chevron, Pill } from "./Pill.tsx";
import { fieldLabel, focusRing } from "./styles.ts";

const chip = "rounded-md bg-zinc-800 px-1.5 py-0.5 font-mono text-xs text-zinc-300";

export function TaskCard({ task }: { task: PlanTaskView }) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const toggle = () => setOpen((o) => !o);

  // Clicking anywhere on the card toggles it, except on its buttons or while selecting text to copy.
  function onCardClick(e: MouseEvent<HTMLElement>) {
    if (e.target instanceof Element && e.target.closest("button") !== null) return;
    if ((window.getSelection()?.toString() ?? "") !== "") return;
    toggle();
  }

  return (
    <article
      onClick={onCardClick}
      className={`h-full cursor-pointer rounded-xl border bg-zinc-900/70 p-4 transition-[border-color,box-shadow] duration-150 ease-out-soft hover:shadow-lg hover:shadow-black/30 ${open ? "border-sky-500/30" : "border-white/[0.08] hover:border-white/[0.14]"}`}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={toggle}
        className={`flex w-full items-start gap-3 rounded-lg text-left ${focusRing}`}
      >
        <span className={`${chip} shrink-0`}>{safeText(task.id, 24)}</span>
        <span className="min-w-0 flex-1 text-sm leading-relaxed break-words text-zinc-100">
          {safeText(task.goal, 1000)}
        </span>
        <Pill tone={agentTone(task.assigned_agent)}>{safeText(task.assigned_agent, 32)}</Pill>
        <Chevron open={open} />
      </button>

      <Expandable open={open} id={detailsId}>
        <p className="pt-3 text-sm leading-relaxed break-words text-zinc-400">
          <span className="text-zinc-500">Why this agent: </span>
          {safeText(task.assignment_reason, 1000)}
        </p>
      </Expandable>

      <div className="mt-4 space-y-1.5">
        <h3 className={fieldLabel}>Allowed files</h3>
        <ul className="flex flex-wrap gap-1.5">
          {task.allowed_files.map((file, i) => (
            // Index in the key: the plan could list the same path twice.
            <li key={`${i}:${file}`} className={`${chip} break-all`}>
              {safeText(file, 200)}
            </li>
          ))}
        </ul>
      </div>

      <div className="mt-4 space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className={fieldLabel}>Acceptance test</h3>
          <CopyButton text={() => clipboardText(task.acceptance_test)} />
        </div>
        {/* Never shortened: Copy takes all of it, and nobody should paste a line they did not see. */}
        <pre
          className={`rounded-lg border border-white/[0.06] bg-zinc-950/60 p-2.5 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-zinc-300`}
        >
          {safeText(task.acceptance_test, 4000)}
        </pre>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-1.5 text-xs text-zinc-500">
        {task.dependencies.length > 0 ? (
          <>
            <span>after</span>
            {task.dependencies.map((dep, i) => (
              <span key={`${i}:${dep}`} className={chip}>
                {safeText(dep, 24)}
              </span>
            ))}
          </>
        ) : (
          <span>No dependencies</span>
        )}
        {task.role !== undefined && (
          <>
            <span className="ml-2">role</span>
            <span className={chip}>{safeText(task.role, 40)}</span>
          </>
        )}
      </div>
    </article>
  );
}
