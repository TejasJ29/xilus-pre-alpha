// Finds the messages in an agent's final answer. That text is untrusted, so the forms are strict, and
// what is found is only ever shown and put in a prompt as data.
import { agentText } from "../run/findings.ts";

export const MAX_QUESTIONS = 3; // of one agent in one try
export const MAX_NOTES = 3; // of one answer
export const MAX_MESSAGE_CHARS = 1500;

// `step`: the place in the plan of the agent it is for, starting at 1. Null: the Lead, or the whole team.
export type FoundMessage = { step: number | null; text: string };

const QUESTION = /^QUESTION TO (?:LEAD|STEP (\d{1,2}))(?=[:*])/;
const NOTE = /^NOTE TO (?:TEAM|STEP (\d{1,2}))(?=[:*])/;

// Reads a line that begins with a keyword. Agents like to write that keyword, or the whole line, in bold.
// The text behind it stays as it is: ** also stands in file patterns and in code.
function readLine(keyword: RegExp, line: string): FoundMessage | null {
  const isBold = line.startsWith("**");
  const match = keyword.exec(isBold ? line.slice(2) : line);
  if (match === null) return null;
  const [found, step] = match;
  let rest = line.slice(found.length + (isBold ? 2 : 0));
  const endsBefore = isBold && rest.startsWith("**:"); // **NOTE TO TEAM**: text
  if (endsBefore) rest = rest.slice(2);
  if (!rest.startsWith(":")) return null;
  rest = rest.slice(1);
  if (isBold && !endsBefore) rest = rest.startsWith("**") ? rest.slice(2) : rest.replace(/\*\*$/, "");
  return { step: step === undefined ? null : Number(step), text: rest };
}

// Only an answer that begins with a question is one. Anywhere else it is just talk, and the work counts
// as finished.
export function findQuestion(answer: string): FoundMessage | null {
  const [first = "", ...rest] = answer.trim().split(/\r?\n/);
  const found = readLine(QUESTION, first.trimEnd());
  if (found === null) return null;
  const text = agentText([found.text, ...rest].join("\n"), MAX_MESSAGE_CHARS);
  return text === "" ? null : { step: found.step, text };
}

// Lines between ``` or ~~~ are code, and so are lines that stand far to the right: an agent shows there
// what it wrote into a file.
const FENCE = /^ {0,3}(`{3,}(?!.*`)|~{3,})/; // not ```code``` in one line
const AT_THE_LEFT = /^ {0,3}(?=\S)/;

// Each note goes on until the next one, or the end.
export function findNotes(answer: string): FoundMessage[] {
  const notes: { step: number | null; lines: string[] }[] = [];
  let fence: string | null = null; // what the code we are in began with
  for (const line of answer.split(/\r?\n/)) {
    const mark = FENCE.exec(line)?.[1];
    // Only the same mark ends it, or a longer one, with nothing behind it.
    const ends = fence !== null && mark?.startsWith(fence) && line.trim() === mark;
    const isCode = fence !== null || !AT_THE_LEFT.test(line);
    if (ends) fence = null;
    else fence ??= mark ?? null;
    const found = isCode ? null : readLine(NOTE, line.trim());
    if (found !== null) notes.push({ step: found.step, lines: [found.text] });
    else notes.at(-1)?.lines.push(line);
  }
  return notes
    .map(({ step, lines }) => ({ step, text: agentText(lines.join("\n"), MAX_MESSAGE_CHARS) }))
    .filter(({ text }) => text !== "")
    .slice(0, MAX_NOTES);
}
