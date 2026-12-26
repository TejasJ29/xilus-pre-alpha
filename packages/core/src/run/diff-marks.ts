// What a difference made by diff-lines.ts says about parts that cannot be shown. No Node in here, so the
// page can use the same words to find them.

const NOT_SHOWN = /^\\ \(\d+ (?:added|removed) lines that are not text, not shown\)$/m;

// Only git starts a line with a backslash, so no file can write this note itself.
export const notTextNote = (count: number, what: "added" | "removed"): string =>
  `\\ (${count} ${what} lines that are not text, not shown)`;

// True if a difference has such a note.
export const hidesLines = (text: string): boolean => NOT_SHOWN.test(text);

// How a hidden character is shown.
export const mark = (ch: string): string =>
  `<U+${(ch.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}>`;

const MARKS = /<U\+[0-9A-F]{4,6}>/g;

// The different marks in a text. A file that has such words in it as plain text counts too: nobody can
// tell them apart afterwards, and a warning too many is the safe side.
export const marksIn = (text: string): string[] => [...new Set(text.match(MARKS) ?? [])];

const BYTE_ORDER_MARK = "<U+FEFF>";

// The marks a difference brings in: not those of lines that were there before or are taken out. One byte
// order mark at the very start of a file does not count: many Windows programs write it, and it hides nothing.
export function marksBroughtIn(difference: string): string[] {
  let isTop = false; // the next line of the new file is its first one
  const brought = difference.split("\n").map((line) => {
    if (line.startsWith("@@ ")) isTop = /^@@ -\S+ \+1[, ]/.test(line);
    if (!/^[+ ]/.test(line)) return "";
    const isFirst = isTop;
    isTop = false;
    if (!line.startsWith("+")) return "";
    return isFirst && line.startsWith(`+${BYTE_ORDER_MARK}`) ? line.slice(1 + BYTE_ORDER_MARK.length) : line;
  });
  return marksIn(brought.join("\n"));
}
