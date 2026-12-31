// The files of the project for the message box: an "@" opens a list of them (box-list.js). What is typed behind
// it need not be the exact name.

export type BoxFile = {
  path: string; // from the top of the project; that of a folder ends in "/"
  name: string; // its last part
  folder: string; // what stands before that
  isFolder: boolean;
  isNew: boolean; // git does not know it yet, so it is not in the copy that the Lead reads
  // To compare with what is typed:
  plain: string;
  nameAt: number; // where the name begins in it
  initials: string; // of the words in the name: "hp" for HomePage and for home-page
};

// Without capitals and accents. Who uses Windows may type a "\".
const plainOf = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").replaceAll("\\", "/").toLowerCase();

const WORD_STARTS = /(?<![\p{L}\p{N}])[\p{L}\p{N}]|\p{Lu}(?=\p{Ll})/gu;

function toBoxFile(path: string, isNew: boolean): BoxFile {
  const isFolder = path.endsWith("/");
  const cut = path.lastIndexOf("/", path.length - 2) + 1;
  const [folder, name] = [path.slice(0, cut), path.slice(cut)];
  return {
    ...{ path, name, folder, isFolder, isNew, plain: plainOf(path) },
    nameAt: plainOf(folder).length,
    initials: plainOf((name.match(WORD_STARTS) ?? []).join("")),
  };
}

// From the top of the project downwards, and at the same height by name: first the folders, then the files, then
// what the Lead cannot read yet, and last what begins with a dot, because hardly anybody means that.
function placeOf({ path, isFolder, isNew }: BoxFile): number {
  const depth = path.split("/").length - (isFolder ? 1 : 0);
  return depth * 8 + (/(?:^|\/)\./.test(path) ? 4 : 0) + (isNew ? 2 : 0) + (isFolder ? 0 : 1);
}

// `files` and `newFiles`: as the server gives them (GET /api/projects/files). Their folders can be named too.
export function toBoxFiles({ files, newFiles }: { files: string[]; newFiles: string[] }): BoxFile[] {
  const isNewOf = new Map<string, boolean>();
  const add = (path: string, isNew: boolean) => {
    for (let at = path.indexOf("/"); at !== -1; at = path.indexOf("/", at + 1)) {
      const folder = path.slice(0, at + 1);
      if (!isNewOf.has(folder)) isNewOf.set(folder, isNew);
    }
    isNewOf.set(path, isNew);
  };
  for (const path of files) add(path, false);
  for (const path of newFiles) add(path, true);
  const all = [...isNewOf].map(([path, isNew]) => toBoxFile(path, isNew));
  return all
    .map((file) => ({ file, place: placeOf(file) }))
    .sort((a, b) => a.place - b.place || (a.file.plain < b.file.plain ? -1 : 1))
    .map(({ file }) => file);
}

const startsWord = (text: string, at: number) => at === 0 || !/[\p{L}\p{N}]/u.test(text.charAt(at - 1));

const MAX_SKIPS = 3;
// How often something has to be left out to find the letters of `typed` in the text, from the beginning of a word
// on: "hmjs" is in "home.js" with two. Null: they are not there like that, or with too much between them.
function skipsIn(text: string, typed: string): number | null {
  let fewest: number | null = null;
  const first = typed.charAt(0);
  for (let start = text.indexOf(first); start !== -1; start = text.indexOf(first, start + 1)) {
    if (!startsWord(text, start)) continue;
    let at = start;
    let skips = 0;
    for (let i = 1; i < typed.length && skips <= MAX_SKIPS; i++) {
      const next = text.indexOf(typed.charAt(i), at + 1);
      if (next === -1) return fewest; // nor behind any later beginning
      if (next !== at + 1) skips++;
      at = next;
    }
    if (skips <= MAX_SKIPS && skips < (fewest ?? Infinity)) fewest = skips;
  }
  return fewest;
}

// How far a file is from what is typed: the less the better. Null: that is not it.
type Distance = (file: BoxFile, typed: string) => number | null;

const asTyped: Distance = ({ plain, nameAt, initials }, typed) => {
  const inName = plain.indexOf(typed, nameAt);
  if (inName === nameAt) return 0;
  if (inName !== -1 && startsWord(plain, inName)) return 1;
  if (initials.startsWith(typed)) return 2;
  if (inName !== -1) return 3;
  const inPath = plain.indexOf(typed);
  return inPath === -1 ? null : startsWord(plain, inPath) ? 4 : 5;
};

const withLettersLeftOut: Distance = ({ plain, nameAt }, typed) => {
  const inName = skipsIn(plain.slice(nameAt), typed);
  if (inName !== null) return inName;
  const inPath = skipsIn(plain, typed);
  return inPath === null ? null : MAX_SKIPS + 1 + inPath;
};

const MAX_FOUND = 50;
// The best first. Of two that fit as well as each other: the one that the Lead can read, and then the shorter one.
function nearest(files: BoxFile[], typed: string, distance: Distance): BoxFile[] {
  const found: { file: BoxFile; order: number }[] = [];
  for (const file of files) {
    const far = distance(file, typed);
    if (far !== null) found.push({ file, order: far * 10_000 + (file.isNew ? 5000 : 0) + file.path.length });
  }
  return found
    .sort((a, b) => a.order - b.order)
    .slice(0, MAX_FOUND)
    .map(({ file }) => file);
}

export function findFiles(files: BoxFile[], typed: string): BoxFile[] {
  const wanted = plainOf(typed).replace(/^\.?\//, "");
  if (wanted === "") return files.slice(0, MAX_FOUND);
  const found = nearest(files, wanted, asTyped);
  // Letters left out fit a lot by chance, so only when nothing is there as it is typed. Two letters fit nearly all.
  return found.length > 0 || wanted.length < 3 ? found : nearest(files, wanted, withLettersLeftOut);
}

// What is typed behind an "@", up to the cursor, and where that "@" stands. Inside a word it belongs to the word,
// as in an address. A name with spaces stands in quotes.
export function mentionAt(text: string, cursor: number): { start: number; typed: string } | null {
  const word = /(?:^|\s)(@(?:"[^"\n]*|[^\s"]*))$/.exec(text.slice(0, cursor))?.[1];
  return word === undefined ? null : { start: cursor - word.length, typed: word.replace(/^@"?/, "") };
}

// How the file is written into the message. The Lead is told what it means (lead-chat-prompt.ts in core).
export const mentionOf = (path: string): string =>
  /[\s"]/.test(path) ? `@"${path.replaceAll('"', '\\"')}"` : `@${path}`;
