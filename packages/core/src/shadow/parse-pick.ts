// Reads the shadow agent's answer. Its text is untrusted: only ids from the candidate list can come
// out of here, and an answer that breaks any rule is refused as a whole, never repaired.
import { z } from "zod";
import { clean } from "../runner/redact.ts";
import { hasControlChars } from "../storage/tasks.ts";
import { MAX_SKILLS_PER_PROMPT } from "../templates/skills.ts";

// Far more than three ids and one sentence need.
export const MAX_ANSWER_CHARS = 1000;
// A little more than the prompt asks for, so a slightly long sentence does not waste the run.
export const MAX_REASON_CHARS = 300;

export type PickCheck = { ok: true; skills: string[]; reason: string } | { ok: false; reason: string };

const pickSchema = (candidates: string[]) =>
  z.strictObject({
    skills: z
      .array(z.enum(candidates))
      .min(1)
      .max(MAX_SKILLS_PER_PROMPT)
      .refine((ids) => new Set(ids).size === ids.length),
    reason: z
      .string()
      .max(MAX_REASON_CHARS)
      .refine((text) => text.trim() !== "" && !hasControlChars(text, false)),
  });

// The reasons of a refusal are our own words: they never quote the answer.
export function parsePick(answer: string | null, candidates: string[]): PickCheck {
  if (answer === null || answer.trim() === "")
    return { ok: false, reason: "the shadow agent gave no answer" };
  // Checked first, so nothing below ever works on a huge text.
  if (answer.length > MAX_ANSWER_CHARS) {
    return { ok: false, reason: "the shadow agent's answer was too long" };
  }
  // One ```json fence around the whole answer is fine, as for the lead's plan. Any other text is not.
  const body = answer.trim();
  const fenced = /^```json[ \t]*\r?\n([\s\S]*)\r?\n```$/.exec(body);
  let value: unknown;
  try {
    value = JSON.parse(fenced?.[1] ?? body);
  } catch {
    return { ok: false, reason: "the shadow agent's answer was not exactly one JSON object" };
  }
  const parsed = pickSchema(candidates).safeParse(value);
  if (!parsed.success) return { ok: false, reason: "the shadow agent's answer broke the rules for a choice" };
  return { ok: true, skills: parsed.data.skills, reason: clean(parsed.data.reason.trim(), MAX_REASON_CHARS) };
}
