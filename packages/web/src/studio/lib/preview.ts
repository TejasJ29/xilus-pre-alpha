// The preview of the work: when there is something to show, and what the panel says when there is not.
import type { Reply } from "../../tessera/api.ts";
import { isPreviewUrl } from "../../tessera/preview-url.ts";
import type { Run } from "../../tessera/runs.ts";

export type Preview =
  | { status: "opening" }
  | { status: "open"; url: string; note: string | null; version: string }
  | { status: "problem"; text: string };

// The version a preview would show: all steps together. Null: there is none yet.
export function previewVersion(run: Run | undefined): string | null {
  const final = run?.plan.final;
  if (!final || !["needs_check", "waiting_for_ok", "failed", "merged"].includes(final.state)) return null;
  return final.candidate ?? final.planTip;
}

export function previewFrom(reply: Reply, version: string): Preview {
  if (!reply.ok) return { status: "problem", text: reply.error };
  const { url, note } = (reply.data ?? {}) as { url?: unknown; note?: unknown };
  if (typeof url !== "string" || !isPreviewUrl(url)) {
    return { status: "problem", text: "The preview could not be opened." };
  }
  return { status: "open", url, note: typeof note === "string" ? note : null, version };
}

export function noPreviewText(run: Run | undefined): string {
  if (run === undefined) return "Here you can try out what the agents made.";
  switch (run.plan.final?.state) {
    case "undone":
    case "dropped":
      return "This work is not in your project, so there is nothing to show.";
    case "checking":
    case "reviewing":
      return "It is being checked right now. You can try it out after that.";
    default:
      return "Here you can try out what the agents made, as soon as every step is done.";
  }
}
