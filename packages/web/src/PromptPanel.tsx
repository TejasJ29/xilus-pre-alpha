// The prompt window: type a goal, get a proposed plan. Everything is shown as React text
// (React escapes it); no HTML is inserted and no links are built from plan text.
import { useState, type KeyboardEvent } from "react";
import { canMakePlan, MAX_GOAL_LENGTH, statusText } from "./plans.ts";
import { usePlanner, useTemplates } from "./usePlanner.ts";
import { counterTone, safeText, shortcutLabel } from "./ui/helpers.ts";
import { Spinner } from "./ui/Pill.tsx";
import { PlanCard } from "./ui/PlanCard.tsx";
import { focusRing, panel, pressable } from "./ui/styles.ts";

// Worked out once: the platform does not change while the page is open.
const SHORTCUT = shortcutLabel(typeof navigator === "undefined" ? "" : navigator.platform);

function counterClass(length: number): string {
  const tone = counterTone(length, MAX_GOAL_LENGTH);
  if (tone === "rose") return "text-rose-400";
  if (tone === "amber") return "text-amber-400";
  return "text-zinc-500";
}

export default function PromptPanel({ token }: { token: string | null }) {
  const [goal, setGoal] = useState("");
  const [template, setTemplate] = useState("");
  const { templates, templateProblem } = useTemplates(token);
  const { plan, submitting, problem, submit } = usePlanner(token);
  const planning = plan?.status === "planning";
  const busy = submitting || planning;
  const canSubmit = token !== null && canMakePlan(goal, template, busy);

  // Ctrl+Enter (Cmd+Enter on a Mac) sends the goal, but only when the button itself would work.
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    if (canSubmit) void submit(goal, template);
  }

  return (
    <>
      <section aria-labelledby="goal-heading" className={`${panel} p-5`}>
        <h2 id="goal-heading" className="text-base font-semibold text-zinc-100">
          New goal
        </h2>
        <p className="mt-1 text-sm text-zinc-400">
          Describe what you want built. The lead agent splits it into tasks for you to review.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-2 text-sm text-zinc-300">
          <label htmlFor="template">Template</label>
          <select
            id="template"
            aria-describedby="template-description"
            className={`rounded-lg border border-white/[0.08] bg-zinc-950 p-2 text-zinc-100 ${focusRing}`}
            value={template}
            onChange={(e) => setTemplate(e.target.value)}
          >
            <option value="">Choose a template</option>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {safeText(t.name, 60)}
              </option>
            ))}
          </select>
          <span id="template-description" className="text-xs text-zinc-500">
            {safeText(templates.find((t) => t.id === template)?.description ?? "", 200)}
          </span>
        </div>
        <textarea
          className={`mt-4 block max-h-96 min-h-29 w-full resize-y rounded-lg border border-white/[0.08] bg-zinc-950/60 p-3 text-sm leading-relaxed text-zinc-100 transition-colors duration-150 ease-out-soft field-sizing-content placeholder:text-zinc-500 hover:border-white/[0.14] focus:border-sky-500/50 ${focusRing}`}
          rows={4}
          maxLength={MAX_GOAL_LENGTH}
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="What should the agents build?"
          aria-label="Goal"
        />
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <span
            className={`text-xs tabular-nums transition-colors duration-150 ${counterClass(goal.length)}`}
          >
            {goal.length} / {MAX_GOAL_LENGTH}
          </span>
          <span className="ml-auto flex items-center gap-1.5 text-xs text-zinc-500">
            <kbd className="rounded border border-white/10 bg-zinc-800 px-1.5 py-0.5 font-sans text-[11px] text-zinc-400">
              {SHORTCUT}
            </kbd>
            <span className="sr-only">sends the goal</span>
          </span>
          <button
            type="button"
            className={`inline-flex items-center gap-2 rounded-lg bg-sky-500 px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-sky-500 ${pressable} ${focusRing}`}
            disabled={!canSubmit}
            onClick={() => void submit(goal, template)}
          >
            {busy && <Spinner />}
            {busy ? "Planning…" : "Make plan"}
          </button>
        </div>
        <p
          className={`mt-3 text-sm ${(problem ?? templateProblem) === null ? "text-zinc-400" : "text-rose-400"}`}
          role="status"
        >
          {safeText(problem ?? templateProblem ?? statusText(plan, submitting), 300)}
        </p>
      </section>
      <PlanCard plan={plan} busy={busy} />
    </>
  );
}
