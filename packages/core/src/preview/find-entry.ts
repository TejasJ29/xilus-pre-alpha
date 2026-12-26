// Decides which page of a project to show first, or says in plain words why there is none.
// It looks at names and at the text of a page and package.json; nothing is run.

export type Entry =
  | { ok: true; path: string; note: string | null } // note: what will not work, for the user
  | { ok: false; reason: string };

// `readText` gives a file's text. It is only called with names from the lists.
export type EntryInput = {
  names: string[]; // every plain file of the commit
  servable: ReadonlySet<string> | ReadonlyMap<string, unknown>; // what the preview can give out
  readText: (path: string) => Promise<string>;
  // Files the plan made or changed. A page among them is what the user wants to see, also when the project
  // has an older start page.
  changed?: string[];
};

export const NOT_A_WEBSITE = "This project has no web page to show.";
export const NEEDS_BUILD =
  "This website has to be built before it can be shown, and the preview cannot do that yet.";
export const NEEDS_SERVER =
  "This website needs its own server program, and the preview does not run programs. It can only show simple websites.";
export const SERVER_NOTE =
  "This project also has its own server program, which does not run here. Parts that need it will not work.";

// The best places first. What was built (dist) comes after the sources, which often work as they are.
const FOLDERS = ["", "public/", "site/", "www/", "web/", "docs/", "src/", "client/", "app/", "frontend/"];
const BUILT = ["dist/", "build/", "out/"];
const SERVER_PACKAGES = new Set(
  "express fastify koa hono @hapi/hapi next nuxt @nestjs/core @remix-run/node socket.io ws".split(" "),
);
const SERVER_FILE =
  /(?:^|\/)(?:manage\.py|wsgi\.py|[^/]+\.php)$|^(?:app|main|server)\.(?:py|rb|go|[cm]?[jt]s)$/;
const SKIPPED = /(?:^|\/)(?:node_modules|tests?|fixtures|coverage|vendor|templates|views)\//;

// Source code a browser cannot read, or a gap that a build tool fills in.
const NOT_BUILT =
  /<script[^>]{0,500}\ssrc\s*=\s*["']?[^"'\s>]{1,300}\.(?:tsx?|jsx|vue|svelte)\b|%PUBLIC_URL%|<%[=-]/i;

const depth = (path: string) => path.split("/").length;

function candidates(input: EntryInput): string[] {
  const pages = input.names.filter(
    (name) => /\.html?$/i.test(name) && input.servable.has(name) && !SKIPPED.test(name),
  );
  const known = [...FOLDERS, ...BUILT]
    .map((folder) => `${folder}index.html`)
    .filter((p) => pages.includes(p));
  const byDepth = (a: string, b: string) => depth(a) - depth(b) || (a < b ? -1 : 1);
  const indexes = pages.filter((p) => /(?:^|\/)index\.html?$/i.test(p)).sort(byDepth);
  // Without any index page only a single page is clear enough.
  const single = pages.length === 1 ? pages : [];
  const start = [...known, ...indexes, ...single];
  const changed = pages.filter((page) => input.changed?.includes(page)).sort(byDepth);
  const changedStart = start.filter((page) => changed.includes(page));
  return [...new Set([...changedStart, ...changed, ...start])].slice(0, 20);
}

async function hasServer({ names, readText }: EntryInput): Promise<boolean> {
  if (names.some((name) => SERVER_FILE.test(name))) return true;
  if (!names.includes("package.json")) return false;
  try {
    const json = JSON.parse(await readText("package.json")) as { dependencies?: object } | null;
    return Object.keys(json?.dependencies ?? {}).some((name) => SERVER_PACKAGES.has(name));
  } catch {
    return false; // not readable: then nothing is said about it
  }
}

export async function findEntry(input: EntryInput): Promise<Entry> {
  const pages = candidates(input);
  const server = await hasServer(input);
  for (const path of pages) {
    if (NOT_BUILT.test(await input.readText(path))) continue;
    return { ok: true, path, note: server ? SERVER_NOTE : null };
  }
  if (pages.length > 0) return { ok: false, reason: NEEDS_BUILD };
  return { ok: false, reason: server ? NEEDS_SERVER : NOT_A_WEBSITE };
}
