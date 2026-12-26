// Makes a difference fit for the reviewer's prompt, line by line. One line can never hide another:
// a difference is only worth reviewing if nothing is missing from it without a word.
import { replaceHidden } from "../hidden-chars.ts";
import { redactSecrets } from "../runner/redact.ts";
import { mark, notTextNote } from "./diff-marks.ts";

const KEY_BEGINS = /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/;
const KEY_ENDS = /-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/;
const KEY_DATA = /[A-Za-z0-9+/=]{40,}/g;

// Each line on its own: a pattern for secrets that reaches over lines, such as a private key without
// an end, would take the code after it along. Inside a key only what looks like key data is hidden.
function hideSecrets(lines: string[]): string[] {
  let inKey = false;
  return lines.map((line) => {
    if (line.startsWith("diff --git ")) inKey = false; // the next file
    // The first character says whether the line is new. It must stay.
    const plain = inKey ? line.charAt(0) + line.slice(1).replace(KEY_DATA, "[REDACTED]") : line;
    const shown = redactSecrets(plain);
    if (KEY_ENDS.test(line)) inKey = false;
    else if (KEY_BEGINS.test(line)) inKey = true;
    return shown;
  });
}

// What a text file never holds: NUL, and what stands for bytes that are no UTF-8. Other control
// characters say nothing (somebody could pad a line of code with them), so they are shown as marks.
const NOT_TEXT = /[\0\uFFFD]/gu;

function isText(line: string): boolean {
  const odd = line.match(NOT_TEXT)?.length ?? 0;
  return odd <= 4 || odd <= line.length / 10;
}

// Lines of an image or another program's file are counted, not shown. Everything else of that file
// stays, also what was removed from it: the reviewer cannot open an old version.
function countNonText(lines: string[]): string[] {
  const shown: string[] = [];
  let [added, removed] = [0, 0];
  const say = (count: number, what: "added" | "removed") => {
    if (count > 0) shown.push(notTextNote(count, what));
  };
  const note = () => {
    say(removed, "removed");
    say(added, "added");
    [added, removed] = [0, 0];
  };
  for (const line of lines) {
    if (line.startsWith("-") && !isText(line)) removed++;
    else if (line.startsWith("+") && !isText(line)) added++;
    else {
      note();
      shown.push(line);
    }
  }
  note();
  return shown;
}

const linesOf = (diff: string) => countNonText(diff.replaceAll("\r\n", "\n").split("\n"));
const lengthOf = (lines: string[]) => lines.reduce((sum, line) => sum + line.length + 1, -1);
const makeSafe = (lines: string[]) => hideSecrets(lines.map((line) => replaceHidden(line, "\t", mark)));

// `diff` is what git printed. Gives its length instead if that is over the limit: known before the slow
// part, so a huge difference does not hold up the app.
export function readableDiff(diff: string, max: number): string | { tooLong: number } {
  const lines = linesOf(diff);
  const length = lengthOf(lines);
  if (length > max) return { tooLong: length };
  const text = makeSafe(lines).join("\n");
  return text.length > max ? { tooLong: text.length } : text;
}

// Only git starts a line with "diff": lines of a file begin with a space, "+", "-" or a backslash.
function perFile(lines: string[]): string[][] {
  const files: string[][] = [];
  for (const line of lines) {
    if (line.startsWith("diff --git ") || files.length === 0) files.push([]);
    files.at(-1)!.push(line);
  }
  return files;
}

// As many whole lines as fit. A single line that is too long is left out with all after it.
function firstLines(lines: string[], max: number): string[] {
  let used = 0;
  const end = lines.findIndex((line) => (used += line.length + 1) > max);
  return end === -1 ? lines : lines.slice(0, end);
}

const CUT_NOTE_CHARS = 80;

// Orders for agents are taken out of the reviewer's copy (own-copy.ts), so this text is the only place
// where it can read them. They get their room first, up to half of it if there are other files.
const ORDERS = /(?:[/ "])(?:claude(?:\.local)?\.md|\.claude)(?=[/ "]|$)/i;
const hasOrders = (lines: string[]) => ORDERS.test(lines[0] ?? "");

// The same text for a difference that is too long: every file gets the same share, and what small
// files do not need goes to the larger ones. So one huge file cannot push the others out of sight.
// `cutFiles` counts the files of which something is missing; each says so in its own place.
export function readableDiffCut(diff: string, max: number): { text: string; cutFiles: number } {
  const files = perFile(linesOf(diff));
  const smallestFirst = files
    .map((lines) => ({ lines, length: lengthOf(lines), first: hasOrders(lines) }))
    .sort((a, b) => Number(b.first) - Number(a.first) || a.length - b.length);
  const orders = smallestFirst.filter(({ first }) => first).length;
  const forOthers = orders < files.length ? 0.5 : 0;
  // Marks for hidden characters are longer than what they stand for, so the first share can be too big.
  for (let budget = max; ; budget = Math.floor(budget / 2)) {
    const shown = new Map<string[], string[]>();
    let cutFiles = 0;
    let left = budget;
    for (const [i, { lines, first }] of smallestFirst.entries()) {
      const room = first ? left - budget * forOthers : left;
      const sharedWith = (first ? orders : files.length) - i;
      const share = Math.max(0, Math.floor(room / sharedWith) - CUT_NOTE_CHARS);
      const kept = firstLines(lines, share);
      const safe = makeSafe(kept);
      if (kept.length < lines.length) {
        cutFiles++;
        if (kept.length > 0)
          safe.push(`\\ (${lines.length - kept.length} more lines of this file, not shown)`);
      }
      shown.set(lines, safe);
      left -= lengthOf(kept) + 1 + CUT_NOTE_CHARS;
    }
    // In git's own order again. A file without any room is only counted: the list of files names it.
    const text = files.flatMap((lines) => shown.get(lines) ?? []).join("\n");
    if (text.length <= max || budget < 1) return { text: text.slice(0, max), cutFiles };
  }
}
