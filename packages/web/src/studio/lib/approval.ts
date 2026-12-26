// Who accepts finished steps: the Lead ("auto") or the user ("manual"). GET and PUT /api/approval
export type ApprovalMode = "auto" | "manual";

// Null: there is no choice (the server has no Lead for it), or the answer is not understood.
export function readApproval(data: unknown): ApprovalMode | null {
  const { mode } = (data ?? {}) as { mode?: unknown };
  return mode === "auto" || mode === "manual" ? mode : null;
}

export const APPROVAL_CHOICES: { mode: ApprovalMode; label: string; means: string }[] = [
  {
    mode: "auto",
    label: "Auto: the Lead",
    means: "The Lead looks at every finished step and approves it, or asks you when it is not sure.",
  },
  { mode: "manual", label: "Manual: you", means: "Every finished step waits for your yes." },
];
export const ONLY_YOU = "Only you can put the work into your project, at the end.";
