// Makes text that is only data safe to put in an agent's prompt.
//
// Claude Code attaches a file that a prompt names as "@path". Its content would then stand outside our
// data markers, and the text naming it can come from a file an agent wrote. So no data may hold an at
// sign that could start such a name.

// One JSON value on one line. Nothing is lost: "@" is only written in another way.
export const jsonData = (value: unknown): string => JSON.stringify(value).replaceAll("@", "\\u0040");

// For an agent that never sees code: no at sign at all.
export const wordsData = (text: string): string => text.replaceAll("@", "(at)");

// Text and code, kept readable: a space goes after the at sign, so "@src/x" and "@Component" become
// "@ src/x" and "@ Component". Left alone: one inside a word or path (me@example.com, pkg@1.2,
// node_modules/@types), and the "@@" around line numbers in a difference.
const COULD_NAME_A_FILE = /(?<![A-Za-z0-9_/\\])@(?=\S)(?!@(?:\s|$))/g;
export const textData = (text: string): string => text.replace(COULD_NAME_A_FILE, "@ ");

// For every prompt that uses textData.
export const AT_SIGN_NOTE =
  "In the data below, the app put a space after some at signs, so that they cannot name a file for this prompt. Read it as if that space was not there; it is no mistake in the files.";
