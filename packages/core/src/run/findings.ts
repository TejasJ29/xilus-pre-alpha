// Makes text from checks or from an agent fit to put in another agent's prompt, or in a reason.
import { bareText, clean, holdsLikelySecret, truncate } from "../runner/redact.ts";
import { hasControlChars } from "../storage/tasks.ts";

const visibleText = (text: string) => bareText(text).replace(/\r\n?/g, "\n").trim();

// Cleaned after the invisible characters are gone: one inside a secret would hide it from the filter.
export function plainText(text: string, max: number, keep: "start" | "end" = "start"): string {
  const visible = visibleText(text);
  if (keep === "start") return clean(visible, max);
  return clean(visible, Math.max(visible.length, max)).slice(-max);
}

// For what the user typed. clean() guesses from words alone and would turn "Password: at least 8
// characters" into "Password: [REDACTED]": the agent would never hear of that wish. So it only cleans
// a text that seems to hold a real password or key, as with the goal of a plan.
export const cleanTyped = (text: string, max: number): string =>
  holdsLikelySecret(text) ? clean(text, max) : truncate(text, max);

// The same for what one agent writes to another, or to the user: a message, an answer, a correction. The
// reader would only see a hole where a wish such as "Password: at least 8 characters" was.
export function agentText(text: string, max: number): string {
  const visible = visibleText(text);
  // Of a huge text only what clean() looks at: the rest is cut off anyway.
  return holdsLikelySecret(visible.slice(0, max + 1024)) ? clean(visible, max) : truncate(visible, max);
}

export const MAX_NOTE_CHARS = 2000;

// A note without the characters that show nothing. Null if it is empty, too long, or holds control or
// hidden characters.
function visibleNote(text: string): string | null {
  // Pasted prose often carries soft hyphens. Dropping them beats refusing the note.
  const note = text.replaceAll("\u00ad", "").trim();
  if (note.length > MAX_NOTE_CHARS || note.includes("\r") || hasControlChars(note, true)) return null;
  return visibleText(note) || null;
}

// What the Lead wrote for another agent, made fit to save and to put in a prompt.
export function cleanNote(text: string): string | null {
  const note = visibleNote(text);
  // The limit leaves room for marks that are longer than the secrets they replace: nothing is cut.
  return note === null ? null : cleanTyped(note, 20 * MAX_NOTE_CHARS);
}

export const KEY_IN_NOTE =
  "the note holds something that looks like a real key or password; take it out first";

// What the user wrote when sending work back or asking for a repair. A key is refused and not hidden:
// else the agent would get a note with a hole in it, and nobody would tell the user.
export function readNote(
  text: string,
  { mayBeEmpty }: { mayBeEmpty: boolean },
): { ok: true; note: string } | { ok: false; kind: "invalid"; reason: string } {
  if (mayBeEmpty && text.trim() === "") return { ok: true, note: "" };
  const note = visibleNote(text);
  if (note === null) {
    const length = mayBeEmpty ? "at most" : "1 to";
    const reason = `the note must have ${length} ${MAX_NOTE_CHARS} characters, and no hidden or control characters`;
    return { ok: false, kind: "invalid", reason };
  }
  if (holdsLikelySecret(note)) return { ok: false, kind: "invalid", reason: KEY_IN_NOTE };
  return { ok: true, note };
}

// File names and git messages can hold anything, so only plain characters reach a reason.
export function shortReason(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return clean(text.replace(/[^\x20-\x7e]+/g, " ").trim(), 300);
}
