// Looks for real keys and passwords in what a task adds. In git a key stays for ever, also when a later
// commit takes it out, so the app looks before it commits, and once more before the review.
//
// It only finds what looks like a key of a known kind, and passwords in .env files. It is a net for
// mistakes, not for an agent that hides a key on purpose. Not found: new data between the old first and
// last line of a private key that was there before.
import { removeHidden } from "../hidden-chars.ts";
import { findKeys, isSecretName } from "../runner/redact.ts";
import { plainText } from "../run/findings.ts";
import type { SecretPlace } from "../storage/secrets.ts";

// For `git diff` and `git log`. Every file counts as text: a key can also stand in a file with odd bytes.
export const SCAN_FLAGS = [
  ...[
    "--patch",
    "--unified=0",
    "--inter-hunk-context=0",
    "--text",
    "--no-renames",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
  ],
  ...["--ignore-submodules=none", "--src-prefix=a/", "--dst-prefix=b/", "--output-indicator-new=+"],
  "--output-indicator-old=-",
];

// Between the commits in the output of `git log`, oldest first.
export const LOG_FLAGS = ["--reverse", "--format=tformat:commit", ...SCAN_FLAGS];

type Line = { file: string; line: number; text: string };
type Changes = { added: Line[]; removed: Line[] };

// Windows programs also write text with a NUL after every letter, and old files have only \r between
// their lines. Empty lines say nothing.
const bareLines = (text: string) =>
  text
    .replaceAll("\0", "")
    .split("\r")
    .map((part) => removeHidden(part, "\t"))
    .filter((part) => part !== "");

// Only the counts in the "@@" line say what belongs to a file: its own lines can look like git's.
function changesIn(diff: string): Changes[] {
  let changes: Changes = { added: [], removed: [] };
  const all = [changes];
  let [file, oldFile, line, oldLeft, newLeft] = ["", "", 0, 0, 0];
  const nameIn = (text: string) =>
    text
      .slice(4)
      .replace(/^"?[ab]\//, "")
      .replace(/"?\t?$/, "");
  for (const text of diff.split("\n")) {
    if (oldLeft > 0 && text.startsWith("-")) {
      oldLeft--;
      for (const part of bareLines(text.slice(1)))
        changes.removed.push({ file: oldFile, line: 0, text: part });
    } else if (newLeft > 0 && text.startsWith("+")) {
      newLeft--;
      for (const part of bareLines(text.slice(1))) changes.added.push({ file, line, text: part });
      line++;
    } else if (text === "commit") {
      all.push((changes = { added: [], removed: [] }));
    } else if (text.startsWith("+++ ")) {
      file = nameIn(text);
    } else if (text.startsWith("--- ")) {
      oldFile = nameIn(text);
    } else {
      // eslint-disable-next-line security/detect-unsafe-regex -- every part can match in one way only
      const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
      if (hunk === null) continue;
      oldLeft = Number(hunk[1] ?? 1);
      line = Number(hunk[2]);
      newLeft = Number(hunk[3] ?? 1);
    }
  }
  return all;
}

// What people write where a key would be: examples in a guide, made-up values in a test.
const MADE_UP = /example|placeholder|dummy|fake|your|change.?me|redacted|xxxx|abcdef|123456/i;
const isMadeUp = (value: string) => MADE_UP.test(value) || new Set(value).size < 8;

// The part of a JWT that says what it is for. The "anon" ones of Supabase are made for web pages.
function isHarmlessToken(key: string): boolean {
  const said = Buffer.from(key.split(".")[1] ?? "", "base64url").toString("utf8");
  return MADE_UP.test(said) || /"role":\s*"anon"/.test(said);
}

function isRealKey(key: string): boolean {
  // Names in a style sheet can look like "sk-loading-spinner-large".
  if (key.startsWith("sk-") && !/\d/.test(key)) return false;
  return !isMadeUp(key) && !(key.startsWith("eyJ") && isHarmlessToken(key));
}

const KEY_BLOCK = /^-----BEGIN /;
const BLOCK_BEGIN = /-----BEGIN (?:[A-Z ]*PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----/;
const KEY_DATA = /[A-Za-z0-9+/]{40,}/;
// A key block may begin with a few lines about itself.
const DATA_WITHIN = 5;
const MAX_BLOCK = 300; // lines; the largest keys have about 200

// The data of every private key that begins in line `i`, each as one text however its lines are broken.
// All of it: the first line is the same in every key of some kinds.
function keyBlocks(lines: Line[], i: number): string[] {
  const { file = "", text = "" } = lines.at(i) ?? {};
  const blocks = text
    .split(BLOCK_BEGIN)
    .slice(1)
    .map((block) => [block]);
  // Only the last one can go on in the next lines.
  const last = blocks.at(-1) ?? [];
  for (const next of lines.slice(i + 1, i + 1 + MAX_BLOCK)) {
    if (next.file !== file || last.at(-1)?.includes("-----END ")) break;
    const [before = "", another] = next.text.split("-----BEGIN ", 2);
    last.push(before);
    if (another !== undefined) break;
  }
  return blocks.flatMap((parts) => {
    const [data = ""] = parts.join("\n").split("-----END ", 1);
    // Code that works with keys names the first line of a block. It is only a key with its data.
    const begin = data.split("\n", 1 + DATA_WITHIN);
    if (!begin.some((line) => KEY_DATA.test(line))) return [];
    // "\\n" also stands in code for the end of a line.
    return [data.replace(/\\[nr]/g, "").replace(/[^A-Za-z0-9+/=]/g, "")];
  });
}

// eslint-disable-next-line security/detect-unsafe-regex -- every part can match in one way only
const ENV_FILE = /(?:^|\/)\.env(?:\.[^/]*)?$/i;
const ENV_EXAMPLE = /\.(?:example|sample|template|dist|defaults?)$/i;
// eslint-disable-next-line security/detect-unsafe-regex -- every part can match in one way only
const ENV_LINE = /^\s*(?:export\s+)?([\w-]+)\s*=\s*["']?([^"'\s#]{8,})/;
// Web tools put these into the page, where everybody can read them.
const FOR_EVERYBODY = /public|^vite_/i;

function envPassword({ file, text }: Line): string[] {
  if (!ENV_FILE.test(file) || ENV_EXAMPLE.test(file)) return [];
  const [, name = "", value = ""] = ENV_LINE.exec(text) ?? [];
  if (!isSecretName(name) || FOR_EVERYBODY.test(name)) return [];
  if (value.startsWith("$") || MADE_UP.test(value)) return [];
  // All of it, without what may stand behind it.
  const all = text.slice(text.indexOf("=") + 1).trim();
  // In double quotes \" does not end it.
  // eslint-disable-next-line security/detect-unsafe-regex -- every part can match in one way only
  const [, double, single] = /^(?:"((?:\\.|[^"\\])*)"|'([^']*)')\s*(?:#.*)?$/.exec(all) ?? [];
  const quoted = double ?? single;
  return [quoted ?? all.replace(/\s#.*$/, "").trimEnd()];
}

// What is secret in line `i`.
function secretsIn(lines: Line[], i: number): string[] {
  const line = lines.at(i);
  if (line === undefined) return [];
  const keys = findKeys(line.text);
  const secrets = [...keys.filter((key) => !KEY_BLOCK.test(key) && isRealKey(key)), ...envPassword(line)];
  return keys.some((key) => KEY_BLOCK.test(key)) ? [...secrets, ...keyBlocks(lines, i)] : secrets;
}

// Where a secret is. The values are private, so that they cannot end up in the log or in an answer by
// accident: JSON and console.log leave them out.
export class FoundSecret {
  readonly file: string;
  readonly line: number;
  readonly #values: string[];
  constructor(file: string, line: number, values: string[]) {
    this.file = file;
    this.line = line;
    this.#values = values;
  }
  get values(): string[] {
    return this.#values;
  }
}

// After so many values that the user did not allow, nobody asks about the rest: they are more than the user
// can allow in one go (storage/secrets.ts).
const MAX_REFUSED = 11;

// `diff` is what git printed with one of the lists of flags above. `allowed`: the user said that
// this value is not secret.
export function findSecrets(diff: string, allowed: (value: string) => boolean = () => false): FoundSecret[] {
  const places: FoundSecret[] = [];
  const known = new Map<string, boolean>(); // asking is slow
  let refused = 0;
  const isAllowed = (value: string) => {
    let answer = known.get(value);
    if (answer === undefined) {
      answer = refused < MAX_REFUSED && allowed(value);
      if (!answer) refused++;
      known.set(value, answer);
    }
    return answer;
  };
  // Was there before the task: such a key was only moved, or something else in its line was changed.
  const old = new Set<string>();
  const found = new Set<string>();
  for (const { added, removed } of changesIn(diff)) {
    // Not what an earlier commit of this task brought: that is in the history now.
    for (const i of removed.keys()) {
      for (const secret of secretsIn(removed, i)) if (!found.has(secret)) old.add(secret);
    }
    for (const [i, { file, line }] of added.entries()) {
      const values = secretsIn(added, i).filter((secret) => !old.has(secret) && !isAllowed(secret));
      for (const secret of values) found.add(secret);
      if (values.length > 0) places.push(new FoundSecret(file, line, values));
    }
  }
  return places;
}

// Says where, and never what. The name of a file could hold a key too.
export const placesOf = (secrets: FoundSecret[]): SecretPlace[] =>
  secrets.map(({ file, line }) => ({ file: plainText(file, 200).replace(/[\n\t]/g, "?"), line }));

export function secretsText(secrets: FoundSecret[]): string {
  const places = placesOf(secrets);
  const shown = places.slice(0, 3).map(({ file, line }) => `${file} line ${line}`);
  const more = places.length > 3 ? ` and ${places.length - 3} more` : "";
  // No colon after "password": the filter for secrets would hide what follows.
  return `there seems to be a real key or password in ${shown.join(", ")}${more}`;
}
