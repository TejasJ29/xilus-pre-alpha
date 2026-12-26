// Reads the Lead's answer in a project chat. It is agent text, so nothing here trusts it.
import { z } from "zod";
import { MAX_GOAL_LENGTH } from "../plan/run-planning.ts";
import { cleanNote, MAX_NOTE_CHARS } from "../run/findings.ts";
import { clean, holdsLikelySecret } from "../runner/redact.ts";

export type LeadProposal = { goal: string; summary: string[] };
// What an agent should correct in the newest plan's work. `step`: its number, or null for the whole work.
export type LeadFix = { step: number | null; note: string };
export type LeadAnswer = {
  message: string;
  choices: string[];
  proposal: LeadProposal | null;
  fix: LeadFix | null;
};

const MAX_MESSAGE = 4000;

const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !value.includes("\0"));

const answerSchema = z.strictObject({
  message: text(MAX_MESSAGE),
  choices: z.array(text(80)).max(6),
  proposal: z
    .strictObject({ goal: text(MAX_GOAL_LENGTH), summary: z.array(text(200)).min(1).max(6) })
    .nullable()
    .default(null),
  fix: z
    .strictObject({ step: z.int().min(1).max(99).nullable(), note: text(MAX_NOTE_CHARS) })
    .nullable()
    .default(null),
});

// Some room, because a redaction marker can be longer than what it replaces.
const cleaned = (value: string, max: number) => clean(value, max + 500);

// Null when the answer was meant to be JSON but is not what was asked for: the user never sees it raw.
// Plain words without any JSON are a message like any other.
export function parseLeadAnswer(resultText: string | null): LeadAnswer | "goal_holds_secret" | null {
  const whole = resultText?.trim() ?? "";
  if (whole === "") return null;
  const fenced = /```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```/.exec(whole)?.[1];
  let value: unknown;
  try {
    value = JSON.parse(fenced ?? whole);
  } catch {
    if (whole.startsWith("{") || fenced !== undefined || whole.includes('"message"')) return null;
    return { message: cleaned(whole, MAX_MESSAGE), choices: [], proposal: null, fix: null };
  }
  const parsed = answerSchema.safeParse(value);
  if (!parsed.success) return null;
  const { message, choices, proposal, fix } = parsed.data;
  if (proposal !== null && fix !== null) return null; // two different things to start at once
  // The goal goes on to the planner as it is: hiding a part would silently lose a requirement.
  if (proposal !== null && holdsLikelySecret(proposal.goal)) return "goal_holds_secret";
  const note = fix === null ? null : cleanNote(fix.note);
  if (fix !== null && note === null) return null;
  return {
    message: cleaned(message, MAX_MESSAGE),
    choices: choices.map((choice) => cleaned(choice, 80)),
    proposal: proposal && {
      goal: proposal.goal,
      summary: proposal.summary.map((line) => cleaned(line, 200)),
    },
    // A redaction marker may have made it longer than the server takes.
    fix: fix && note !== null ? { step: fix.step, note: note.slice(0, MAX_NOTE_CHARS) } : null,
  };
}
