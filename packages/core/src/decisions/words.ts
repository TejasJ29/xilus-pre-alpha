// The small parts the sentences of the decision log are made of. Names, reasons and files were written by
// agents or by the user, so everything goes through the same cleaning as elsewhere. What the log does not
// say stays null: a reason is never made up.
import { KNOWN_TOOLS } from "../agents/known-tools.ts";
import { shortTitle } from "../plan/short-title.ts";
import { agentText, plainText } from "../run/findings.ts";

const MAX_WHY = 4000; // more than a note or an answer of the Lead can have, so those are never cut

export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
export const asSentence = (text: string) => `${capital(text).replace(/[.\s]+$/, "")}.`;

// Null: a goal with nothing to read in it.
export const titleOf = (goal: string): string | null =>
  shortTitle(agentText(goal.slice(0, 2000), 2000)) || null;

// What the user or the Lead wrote.
export const reasonOf = (text: unknown): string | null =>
  typeof text === "string" ? agentText(text, MAX_WHY) || null : null;

// What a reviewer wrote, without the word FAIL above it.
export function findingsOf(text: unknown): string | null {
  if (typeof text !== "string") return null;
  const [first = "", ...rest] = plainText(text, MAX_WHY).split("\n");
  return (/^\**FAIL\**$/.test(first.trim()) ? rest : [first, ...rest]).join("\n").trim() || null;
}

// npm's own lines say nothing about the work.
const FROM_NPM = /^(?:npm (?:error|err!|warn|notice)|> )/i;
const LINES_SHOWN = 4;

// The end of what the project's checks said: that is where they say what failed.
export function endOfOutput(output: unknown): string | null {
  if (typeof output !== "string") return null;
  const lines = plainText(output, MAX_WHY, "end")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !FROM_NPM.test(line));
  return lines.slice(-LINES_SHOWN).join("\n") || null;
}

const FILES_SHOWN = 3;

// "a.js, b.js and 2 more". Null: no file is known. `more`: how many are not in the list.
export function filesInWords(files: unknown, more: unknown = 0): string | null {
  const names = Array.isArray(files) ? files.filter((file) => typeof file === "string") : [];
  if (names.length === 0) return null;
  const left = Math.max(0, names.length - FILES_SHOWN) + (typeof more === "number" ? more : 0);
  const shown = names.slice(0, FILES_SHOWN).map((file) => plainText(file, 120).replace(/\s+/g, " "));
  return left > 0 ? `${shown.join(", ")} and ${left} more` : shown.join(", ");
}

// Where the scan found a key: "src/config.js line 3".
export function placesInWords(found: unknown): string | null {
  const { places, more } = (found ?? {}) as { places?: unknown; more?: unknown };
  const lines = (Array.isArray(places) ? places : []).flatMap((place: unknown) => {
    const { file, line } = (place ?? {}) as { file?: unknown; line?: unknown };
    return typeof file === "string" && typeof line === "number" ? [`${file} line ${line}`] : [];
  });
  return filesInWords(lines, more);
}

// "claude-sonnet" is "Claude Sonnet". An agent of an old version of the app keeps its own name.
export function agentName(id: unknown): string {
  if (typeof id !== "string" || id === "") return "an agent";
  const tool = KNOWN_TOOLS.find((known) => known.id === id);
  return tool?.name ?? plainText(id, 60).split("-").map(capital).join(" ");
}

// Which AI does a job: Claude's models have names of their own.
export function aiName(tool: unknown, model: unknown): string {
  if (typeof model !== "string" || model === "") return agentName(tool);
  return tool === "claude" ? agentName(`claude-${model}`) : `${agentName(tool)} (${plainText(model, 80)})`;
}
