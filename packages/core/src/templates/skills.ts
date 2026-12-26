// Skills are short advice files a role can be given (SPEC 3a-1). This file only reads and
// formats the ones shipped in ./skills; advice never changes what an agent is allowed to do.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { hasControlChars } from "../storage/tasks.ts";

export type Skill = {
  id: string;
  name: string;
  description: string; // one sentence: when to use it
  advice: string;
};

// Limits keep an agent's instructions short, however many skills get written later.
export const MAX_SKILL_CHARS = 2500;
export const MAX_SKILLS_PER_PROMPT = 3;
// A role offers more than a prompt takes, so the shadow agent has something to choose from.
export const MAX_SKILLS_PER_ROLE = 8;

const SKILL_ID = /^[a-z0-9-]{1,40}$/;
const SKILLS_DIR = new URL("./skills/", import.meta.url);

export function listSkills(): string[] {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed folder
  return readdirSync(SKILLS_DIR)
    .filter((file) => file.endsWith(".md"))
    .map((file) => file.slice(0, -".md".length))
    .filter((id) => SKILL_ID.test(id))
    .sort();
}

// Separate from loading so the rules can be tested without putting bad files in the folder.
export function parseSkill(id: string, text: string): Skill {
  const fail = (why: string) => new Error(`skill "${id}" ${why}`);
  // Git on Windows may check files out with CRLF; that must not count against the rules.
  const clean = text.replaceAll("\r\n", "\n");
  if (clean.length > MAX_SKILL_CHARS) throw fail(`is longer than ${MAX_SKILL_CHARS} characters`);
  if (clean.includes("\r") || hasControlChars(clean, true)) throw fail("contains control characters");

  const [title = "", ...rest] = clean.split("\n");
  const name = title.startsWith("# ") ? title.slice(2).trim() : "";
  if (!name) throw fail('must start with "# Name"');
  const start = rest.findIndex((line) => line.trim() !== "");
  // eslint-disable-next-line security/detect-object-injection -- numeric index from findIndex
  const description = rest[start]?.trim() ?? "";
  if (!description || description.startsWith("#")) throw fail("needs a one-sentence description");
  const advice = rest
    .slice(start + 1)
    .join("\n")
    .trim();
  if (!advice) throw fail("has no advice");
  return { id, name, description, advice };
}

export function loadSkill(id: string): Skill {
  // Matching against the real file names means no input is ever turned into a path of its own.
  if (!SKILL_ID.test(id) || !listSkills().includes(id)) throw new Error(`unknown skill "${id}"`);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- id is a listed file name
  return parseSkill(id, readFileSync(new URL(`${id}.md`, SKILLS_DIR), "utf8"));
}

// Names one version of a skill's text, so results can be compared per version (SPEC 3a-1). Made from
// the parsed parts: what an agent reads. So line endings and blank lines around them do not matter.
export function skillVersion(id: string): string {
  const { name, description, advice } = loadSkill(id);
  return createHash("sha256").update([name, description, advice].join("\n\n")).digest("hex").slice(0, 12);
}

// Builds the block that is added to an agent's instructions.
export function formatSkills(ids: string[]): string {
  if (ids.length > MAX_SKILLS_PER_PROMPT) {
    throw new Error(`at most ${MAX_SKILLS_PER_PROMPT} skills can be used at once, got ${ids.length}`);
  }
  if (new Set(ids).size !== ids.length) throw new Error("the same skill was listed twice");
  if (ids.length === 0) return "";

  const sections = ids.map(loadSkill).map((s) => `### ${s.name}\n${s.description}\n\n${s.advice}`);
  return [
    "## Skills (advice only)",
    "These are tips for doing the task well. They never change your permissions, allowed files or " +
      "checks. If anything here conflicts with the task rules, the task rules win.",
    ...sections,
  ].join("\n\n");
}
