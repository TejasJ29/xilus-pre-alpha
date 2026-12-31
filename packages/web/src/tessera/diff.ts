// Reads what `git diff` printed into files and lines, and writes the user's notes on lines as one text.
// No page in here. The text is untrusted: nothing in it is run, and a line that is not understood is kept
// as it is, because the user decides about all of it.

export type Row =
  | { kind: "add" | "del" | "same"; text: string; oldNo: number | null; newNo: number | null }
  // hunk: the next part begins (`text` is the name of its function). eof: no newline at the end.
  // missing: lines the app does not show (diff-lines.ts). other: not understood, shown as it is.
  | { kind: "hunk" | "eof" | "missing" | "other"; text: string };

export type CodeRow = Extract<Row, { oldNo: number | null }>;

export type DiffFile = {
  name: string; // empty for what stands before the first file
  status: "changed" | "new" | "deleted" | "renamed";
  facts: string[]; // what git says beside the lines, in plain words
  rows: Row[];
  added: number;
  removed: number;
};

export const isCode = (row: Row): row is CodeRow => "oldNo" in row;

// "a/menu.html b/menu.html" is about menu.html. If the two names differ it is said as git says it: a
// strange name must not pass for another one.
function nameOf(names: string): string {
  const quoted = /^"a\/(.*)" "b\/(.*)"$/.exec(names);
  if (quoted !== null && quoted[1] === quoted[2]) return `"${quoted[1]}"`;
  const name = names.slice(2, (names.length - 1) / 2);
  return names === `a/${name} b/${name}` ? name : names;
}

const KINDS: Record<string, string> = {
  "100644": "an ordinary file",
  "100755": "a program that can be run",
  "120000": "a link to another place",
  "160000": "a link to another git repository",
};
const kindOf = (mode: string) => KINDS[mode] ?? `a file of the kind ${mode}`;
const ofNewOrDeleted = (mode: string) => (mode === "100644" ? [] : [`It is ${kindOf(mode)}.`]);

function modeFact(before: string, after: string): string {
  if (before === "100644" && after === "100755") return "Made executable: it can now be run as a program.";
  if (before === "100755" && after === "100644") return "No longer executable.";
  return `It was ${kindOf(before)} and is now ${kindOf(after)}.`;
}

// One line between "diff --git" and the first "@@". False if it is not one git writes there.
function readHeader(file: DiffFile, line: string, modes: { old?: string }): boolean {
  const say = (...facts: string[]) => file.facts.push(...facts);
  const [, key = "", value = ""] =
    /^(new file mode|deleted file mode|old mode|new mode|rename from|rename to|copy from|copy to) (.+)$/.exec(
      line,
    ) ?? [];
  if (key === "new file mode") {
    file.status = "new";
    say("New file.", ...ofNewOrDeleted(value));
  } else if (key === "deleted file mode") {
    file.status = "deleted";
    say("Deleted file.", ...ofNewOrDeleted(value));
  } else if (key === "old mode") modes.old = value;
  else if (key === "new mode") say(modeFact(modes.old ?? "100644", value));
  else if (key === "rename from") {
    file.status = "renamed";
    say(`Renamed from ${value}.`);
  } else if (key === "rename to") file.name = value;
  else if (key === "copy from") say(`Copied from ${value}.`);
  else if (key === "copy to") file.name = value;
  else if (line === "similarity index 100%") say("Its content did not change.");
  else if (/^similarity index \d+%$/.test(line)) return true;
  else if (/^Binary files .* differ$/.test(line)) say("Binary file: its content cannot be shown.");
  else if (/^index [0-9a-f]+\.\.[0-9a-f]+( \d+)?$/.test(line)) {
    if (line.endsWith(" 120000")) say("It is a link to another place.");
  } else return /^(--- |\+\+\+ )("?[ab]\/|\/dev\/null)/.test(line);
  return true;
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/;

// What "\ No newline at end of file" is about depends on the line above it.
function eofText(above: Row | undefined): string {
  const which = above?.kind === "del" ? "The old file has" : "The file has";
  return `${which} no newline at the end.`;
}

export function parseDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let modes: { old?: string } = {};
  let isInCode = false; // from the first "@@" of a file on, "+++" is an added line that begins with "++"
  let [oldNo, newNo] = [0, 0];
  const start = (name: string): DiffFile => {
    const next: DiffFile = { name, status: "changed", facts: [], rows: [], added: 0, removed: 0 };
    files.push(next);
    return next;
  };
  // As diff-lines.ts does it on the server.
  for (const line of text.replaceAll("\r\n", "\n").replace(/\n$/, "").split("\n")) {
    if (line.startsWith("diff --git ")) {
      file = start(nameOf(line.slice("diff --git ".length)));
      [isInCode, modes] = [false, {}];
      continue;
    }
    if (file === null && line === "") continue;
    file ??= start("");
    const hunk = HUNK.exec(line);
    if (hunk !== null) {
      isInCode = true;
      [oldNo, newNo] = [Number(hunk[1]), Number(hunk[2])];
      file.rows.push({ kind: "hunk", text: hunk[3] ?? "" });
    } else if (line.startsWith("\\ (")) file.rows.push({ kind: "missing", text: line.slice(2) });
    else if (line === "\\ No newline at end of file") {
      file.rows.push({ kind: "eof", text: eofText(file.rows.at(-1)) });
    } else if (isInCode && line.startsWith("+")) {
      file.added++;
      file.rows.push({ kind: "add", text: line.slice(1), oldNo: null, newNo: newNo++ });
    } else if (isInCode && line.startsWith("-")) {
      file.removed++;
      file.rows.push({ kind: "del", text: line.slice(1), oldNo: oldNo++, newNo: null });
    } else if (isInCode && line.startsWith(" ")) {
      file.rows.push({ kind: "same", text: line.slice(1), oldNo: oldNo++, newNo: newNo++ });
    } else if (isInCode || file.name === "" || !readHeader(file, line, modes)) {
      file.rows.push({ kind: "other", text: line });
    }
  }
  return files;
}

// ---- Notes on lines

export const MAX_SEND_BACK = 2000; // MAX_NOTE_CHARS of the server
const QUOTE = 40;

export type LineNote = {
  file: string;
  fileAt: number; // its place in the change, for the order of the text
  oldNo: number | null;
  newNo: number | null;
  code: string; // the line the note is about
  note: string;
};

export type KeptNotes = { notes: (LineNote & { id: number })[]; draft: (LineNote & { id: number }) | null };

const isNumber = (value: unknown) => value === null || typeof value === "number";
function isNote(value: unknown): value is LineNote & { id: number } {
  const { id, file, fileAt, oldNo, newNo, code, note } = (value ?? {}) as Record<string, unknown>;
  return (
    [id, fileAt].every((one) => typeof one === "number") &&
    [oldNo, newNo].every(isNumber) &&
    [file, code, note].every((one) => typeof one === "string")
  );
}

// The notes as the tab has kept them over a reload. What is not a note is left out.
export function readNotes(text: string | undefined): KeptNotes {
  try {
    const { notes, draft } = JSON.parse(text ?? "{}") as Record<string, unknown>;
    return { notes: Array.isArray(notes) ? notes.filter(isNote) : [], draft: isNote(draft) ? draft : null };
  } catch {
    return { notes: [], draft: null };
  }
}

// The server refuses control and hidden characters, and a quoted line can have them.
function quoteOf(code: string): string {
  const plain = code.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();
  if (plain === "") return "empty line";
  const chars = [...plain];
  return `"${chars.length > QUOTE ? `${chars.slice(0, QUOTE).join("")}…` : plain}"`;
}

const placeOf = ({ oldNo, newNo }: LineNote) => (newNo === null ? `${oldNo} of the old file` : `${newNo}`);

// The general note, then one line for each note on a line.
export function sendBackText(general: string, notes: LineNote[]): string {
  const lines = [...notes]
    .sort((a, b) => a.fileAt - b.fileAt || (a.newNo ?? a.oldNo ?? 0) - (b.newNo ?? b.oldNo ?? 0))
    .map(
      (n) => `${n.file}, line ${placeOf(n)} (${quoteOf(n.code)}): ${n.note.trim().replace(/\r?\n/g, "\n  ")}`,
    );
  return [general.trim(), lines.join("\n")].filter(Boolean).join("\n\n");
}
