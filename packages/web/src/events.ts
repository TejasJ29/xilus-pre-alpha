// Event shape (matches core's StoredEvent) and small pure helpers for showing events.
import { safeText } from "./ui/helpers.ts";

export type AppEvent = {
  id: number;
  timestamp: string;
  agentId: string | null;
  taskId: string | null;
  type: string;
  payload: Record<string, unknown>;
};

// An event as the page keeps it: with its one-line summary worked out once, when it arrives,
// so rendering the list never redoes that work.
export type FeedEvent = AppEvent & { summary: string };

export const MAX_EVENTS = 1000;
export const SUMMARY_LENGTH = 200;

const isStringOrNull = (value: unknown) => value === null || typeof value === "string";

// Server data is still checked: a malformed event must not break the page.
export function isEvent(value: unknown): value is AppEvent {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "number" &&
    Number.isSafeInteger(v.id) &&
    typeof v.timestamp === "string" &&
    typeof v.type === "string" &&
    isStringOrNull(v.agentId) &&
    isStringOrNull(v.taskId) &&
    typeof v.payload === "object" &&
    v.payload !== null &&
    !Array.isArray(v.payload)
  );
}

// The body of GET /api/events: a list, of which only well-formed events are kept.
// Anything that is not a list gives null, so the caller can treat it as a failed request.
export function parseEventList(body: unknown): AppEvent[] | null {
  return Array.isArray(body) ? body.filter(isEvent) : null;
}

export function toFeedEvent(event: AppEvent): FeedEvent {
  return { ...event, summary: summarizePayload(event.payload, SUMMARY_LENGTH) };
}

// Keeps the list newest first and capped. Ids at or below the newest one we already
// have are dropped, so a reconnect can never show an event twice. Summaries are only
// worked out for the events that are actually kept.
export function mergeEvents(current: FeedEvent[], incoming: AppEvent[], max = MAX_EVENTS): FeedEvent[] {
  const newestId = current[0]?.id ?? 0;
  const fresh = incoming
    .filter((event) => event.id > newestId)
    .sort((a, b) => b.id - a.id)
    .slice(0, max)
    .map(toFeedEvent);
  return [...fresh, ...current].slice(0, max);
}

// Payload keys that usually hold the human-readable part, in order of preference.
const SUMMARY_KEYS = ["message", "text", "summary", "error", "command", "tool", "file", "path", "reason"];

// How much of a long text is looked at, in code points. A summary is one short line, so the
// whitespace clean-up never needs to run over a whole large payload.
const SCAN_LIMIT = 1000;

// The first `count` code points of `s`, without walking (or copying) the rest of a long string.
function head(s: string, count: number): string {
  let out = "";
  let taken = 0;
  for (const ch of s) {
    if (taken === count) break;
    out += ch;
    taken++;
  }
  return out;
}

// One line, safe to show as is (hidden characters made visible) and at most maxLength code points.
export function summarizePayload(payload: Record<string, unknown>, maxLength = 140): string {
  let text = "";
  for (const key of SUMMARY_KEYS) {
    // eslint-disable-next-line security/detect-object-injection -- key comes from the fixed list above
    const value = Object.hasOwn(payload, key) ? payload[key] : undefined;
    if (typeof value === "string" && value.length > 0) {
      text = value;
      break;
    }
  }
  if (text === "" && Object.keys(payload).length > 0) text = JSON.stringify(payload);
  const scanned = head(text, SCAN_LIMIT);
  const line = scanned.replace(/\s+/g, " ").trim();
  // safeText cuts by code points (never half an emoji) and marks a cut with "…". A text already
  // cut by the scan limit gets the mark too, even when what is left fits.
  return safeText(scanned.length < text.length ? line + "…" : line, maxLength);
}

export function formatTime(timestamp: string): string {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? timestamp : date.toLocaleTimeString();
}
