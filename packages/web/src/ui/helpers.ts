// Pure display helpers for the dashboard. No React and no DOM here, so they can be unit tested.
import { replaceHidden } from "../../../core/src/hidden-chars.ts";
import type { AppEvent } from "../events.ts";
import { OLD_LINK_TEXT } from "../token.ts";
import type { Status } from "../useEventFeed.ts";

// The colour families the page uses. Each component maps a tone to fixed Tailwind classes.
export type Tone = "sky" | "emerald" | "amber" | "rose" | "violet" | "zinc" | "faint";

const hex = (cp: number) => cp.toString(16).toUpperCase().padStart(4, "0");

// Makes untrusted text safe to show: dangerous invisible characters become a visible marker such as
// ⟨U+202E⟩, and the text is cut to `max` code points (so emoji are never split in half), ending in "…".
// Windows line endings are turned into plain newlines first so they do not show up as markers.
export function safeText(s: string, max: number): string {
  if (max < 1) return "";
  const points = Array.from(s.replace(/\r\n/g, "\n"));
  const cut = points.length > max ? points.slice(0, max - 1) : points;
  // Line breaks and tabs stay. The list of hidden characters is the one that tasks are checked with.
  const shown = replaceHidden(cut.join(""), "\n\t", (ch) => `⟨U+${hex(ch.codePointAt(0) ?? 0)}⟩`);
  return shown + (cut.length < points.length ? "…" : "");
}

export const MAX_JSON_CHARS = 20_000;

// Pretty JSON for the expanded event view, made safe and capped.
export function prettyJson(value: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(value, null, 2) ?? "";
  } catch {
    text = "(this payload cannot be shown)";
  }
  return safeText(text, MAX_JSON_CHARS);
}

// JSON for the clipboard: complete (no cut) and still valid JSON. Hidden characters can only sit inside
// JSON strings, so writing them as \uXXXX escapes keeps the same data while making them visible.
export function clipboardJson(value: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(value, null, 2) ?? "";
  } catch {
    return "";
  }
  // JSON writes a character above U+FFFF as two escapes.
  const escape = (ch: string) =>
    Array.from({ length: ch.length }, (_, i) => `\\u${hex(ch.charCodeAt(i)).toLowerCase()}`).join("");
  return replaceHidden(text, "\n\t", escape);
}

// Plain text for the clipboard: complete, with hidden characters shown as markers so a pasted
// command cannot carry invisible tricks.
export function clipboardText(s: string): string {
  return safeText(s, Number.POSITIVE_INFINITY);
}

// Event type -> colour group for its pill.
export function eventTone(type: string, payload: Record<string, unknown>): Tone {
  switch (type) {
    case "plan_proposed":
    case "merged":
    case "plan_merged":
      return "emerald";
    case "review_result":
      return payload.passed === true ? "emerald" : "zinc";
    case "plan_failed":
    case "plan_check_failed":
    case "plan_merge_failed":
    case "error":
    case "rejected":
    case "task_blocked":
    case "security_finding":
      return "rose";
    case "user_prompt":
      return "violet";
    case "agent_message":
      return "sky";
    case "usage_recorded":
    case "allowance_seen": // background numbers, like usage
      return "faint";
    default:
      return "zinc"; // tool_called, file_changed and everything else
  }
}

// Assigned agent -> colour. Matches on the model family name, so "sonnet-builder" is sky too.
export function agentTone(agent: string): Tone {
  const name = agent.toLowerCase();
  if (name.includes("opus")) return "violet";
  if (name.includes("sonnet")) return "sky";
  if (name.includes("haiku")) return "emerald";
  return "zinc";
}

export type PillView = { tone: Tone; label: string; pulse: boolean };

export function planPill(status: string): PillView {
  if (status === "planning") return { tone: "sky", label: "Planning", pulse: true };
  if (status === "proposed") return { tone: "emerald", label: "Proposed", pulse: false };
  if (status === "failed") return { tone: "rose", label: "Failed", pulse: false };
  return { tone: "zinc", label: safeText(status, 30), pulse: false };
}

// The header pill: the same states and words the page used before.
export function connectionPill(hasToken: boolean, status: Status): PillView {
  if (!hasToken) return { tone: "rose", label: "Open the link printed in the terminal", pulse: false };
  if (status === "connected") return { tone: "emerald", label: "Connected", pulse: false };
  if (status === "reconnecting") return { tone: "amber", label: "Reconnecting…", pulse: false };
  return { tone: "rose", label: OLD_LINK_TEXT, pulse: false };
}

// The small pill next to the Activity heading.
export function livePill(hasToken: boolean, status: Status): PillView {
  if (hasToken && status === "connected") return { tone: "emerald", label: "Live", pulse: true };
  if (hasToken && status === "reconnecting") return { tone: "amber", label: "Reconnecting", pulse: false };
  return { tone: "rose", label: "Disconnected", pulse: false };
}

// Client-side filter: case-insensitive substring match on type, agent or task.
export function matchesFilter(event: AppEvent, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  return [event.type, event.agentId ?? "", event.taskId ?? ""].some((field) =>
    field.toLowerCase().includes(q),
  );
}

// Keyboard hint for "submit": Cmd on Apple devices, Ctrl elsewhere.
export function shortcutLabel(platform: string): string {
  return /mac|iphone|ipad|ipod/i.test(platform) ? "⌘ ⏎" : "Ctrl ⏎";
}

// Character counter colour: amber when close to the limit, rose at the limit.
export function counterTone(length: number, max: number): Tone | null {
  if (length >= max) return "rose";
  if (length > max - 400) return "amber";
  return null;
}
