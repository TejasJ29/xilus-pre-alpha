// Who approves finished steps. Beside the work, and in the settings.
import { useId } from "react";
import { useAct, useStudio } from "../context.ts";
import { APPROVAL_CHOICES, ONLY_YOU } from "../lib/approval.ts";
import { Problem } from "./controls.tsx";

export function ApprovalSwitch({ title = "Who approves finished steps?" }: { title?: string }) {
  const { state } = useStudio();
  const { run, problem, isBusy } = useAct("approval");
  const id = useId();
  const { approvalMode } = state;
  if (approvalMode === null) return null; // there is no Lead for it, so every step is the user's anyway
  const chosen = APPROVAL_CHOICES.find(({ mode }) => mode === approvalMode);
  return (
    <div className="approval">
      <div className="approval-row" role="group" aria-labelledby={id}>
        <span id={id} className="approval-title">
          {title}
        </span>
        {APPROVAL_CHOICES.map(({ mode, label }) => (
          <button
            key={mode}
            type="button"
            className="template"
            aria-pressed={mode === approvalMode}
            aria-disabled={isBusy || undefined}
            onClick={(event) => {
              if (isBusy || event.detail > 1 || mode === approvalMode) return;
              void run(({ api }) => api.send("PUT", "/api/approval", { mode }));
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <p className="note" role="status">
        {chosen?.means} {ONLY_YOU}
      </p>
      <Problem>{problem}</Problem>
    </div>
  );
}
