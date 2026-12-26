// Fields that only newer servers send, read with care: when one is missing or odd, it is simply not shown.
import type { FinalView, LiveTask, Message, Plan } from "../../tessera/runs.ts";

export type CheckResult = "passed" | "failed" | "unclear" | "stopped" | "not_run";
export type Checks = {
  project: CheckResult;
  reviewer: CheckResult;
  from: "checks" | "reviewer" | null; // who wrote `findings`
  findings: string | null; // null with `from`: held back, because it seems to hold a key
};

const RESULTS: CheckResult[] = ["passed", "failed", "unclear", "stopped", "not_run"];
const KINDS: Message["kind"][] = ["note", "question", "answer"];
const REPLIES: Message["reply"][] = ["given", "coming", "none"];
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const extra = (value: object, name: string): unknown => new Map(Object.entries(value)).get(name);

export function checksOf(work: LiveTask | FinalView): Checks | null {
  const checks = extra(work, "checks");
  if (!isRecord(checks)) return null;
  const result = (value: unknown) => RESULTS.find((known) => known === value) ?? "unclear";
  const { from, findings } = checks;
  return {
    project: result(checks.project),
    reviewer: result(checks.reviewer),
    from: from === "checks" || from === "reviewer" ? from : null,
    findings: typeof findings === "string" && findings.trim() !== "" ? findings : null,
  };
}

export const mayStillRun = (work: LiveTask | FinalView) => extra(work, "mayStillRun") === true;

export function leadAsks(task: LiveTask): string | null {
  const text = extra(task, "leadAsks");
  return typeof text === "string" && text.trim() !== "" ? text : null;
}

export const isApprovedByLead = (task: LiveTask) => extra(task, "approvedBy") === "lead";

export function messagesOf(plan: Plan): Message[] {
  const messages = extra(plan, "messages");
  if (!Array.isArray(messages)) return [];
  return messages.flatMap((message: unknown): Message[] => {
    if (!isRecord(message)) return [];
    const { id, from, to, text, timestamp } = message;
    const kind = KINDS.find((known) => known === message.kind);
    if (kind === undefined || typeof id !== "number") return [];
    if (![from, to, text].every((value) => typeof value === "string")) return [];
    const reply = REPLIES.find((known) => known === message.reply);
    return [
      {
        ...{ id, kind, from: String(from), to: String(to), text: String(text) },
        timestamp: typeof timestamp === "string" ? timestamp : "",
        ...(kind === "question" && reply ? { reply } : {}),
      },
    ];
  });
}
