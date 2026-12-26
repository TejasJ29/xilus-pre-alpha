// The running previews: starts and stops them, a few at most and one per commit.
import type { Entry } from "./find-entry.ts";
import { findEntry } from "./find-entry.ts";
import { listCommit, readFileOf } from "./commit-files.ts";
import { startPreviewServer, type PreviewServer } from "./preview-server.ts";

export const MAX_PREVIEWS = 3;
export const IDLE_MS = 30 * 60_000;
const MAX_TEXT_BYTES = 2 * 1024 * 1024; // of a page or package.json that findEntry looks into

// `reason` and `note` are plain words for the user.
export type PreviewResult = { ok: true; url: string; note: string | null } | { ok: false; reason: string };

export type Previews = {
  // `changed`: the files the plan is about; a page among them is shown first.
  start: (projectDir: string, commit: string, changed?: string[]) => Promise<PreviewResult>;
  stop: (projectDir: string, commit: string) => Promise<void>;
  // For closing the app: ends them all, and nothing starts any more.
  stopAll: () => Promise<void>;
};

export type PreviewsConfig = {
  appOrigins: string[]; // such as "http://127.0.0.1:4317": who may show a preview in a frame
  // Only tests change these.
  idleMs?: number;
  maxPreviews?: number;
  emptyHooksDir?: string;
};

type Running = { lastUsed: number; result: Promise<PreviewResult>; server: PreviewServer | null };

const ORIGIN = /^http:\/\/(?:127\.0\.0\.1|localhost):\d{1,5}$/;
const CLOSING: PreviewResult = { ok: false, reason: "The app is closing." };
const FAILED: PreviewResult = { ok: false, reason: "The preview could not be opened." };

export function createPreviews(config: PreviewsConfig): Previews {
  const { appOrigins, idleMs = IDLE_MS, maxPreviews = MAX_PREVIEWS, emptyHooksDir: hooksDir } = config;
  // They become part of a header, so nothing else may be in them.
  if (appOrigins.length === 0 || !appOrigins.every((origin) => ORIGIN.test(origin))) {
    throw new Error("appOrigins must be local http origins");
  }
  const running = new Map<string, Running>();
  const stopping = new Set<Promise<void>>();
  let closed = false;

  async function open(
    projectDir: string,
    commit: string,
    changed: string[],
    mine: Running,
  ): Promise<PreviewResult> {
    const { files, names } = listCommit(projectDir, commit, hooksDir);
    const readText = async (path: string) => {
      const file = files.get(path);
      if (file === undefined || file.size > MAX_TEXT_BYTES) return "";
      return (await readFileOf(projectDir, file, { hooksDir })).toString("utf8");
    };
    const entry: Entry = await findEntry({ names, servable: files, readText, changed });
    if (!entry.ok) return entry;
    const onRequest = () => (mine.lastUsed = Date.now());
    mine.server = await startPreviewServer({
      ...{ projectDir, files, entry: entry.path, appOrigins, hooksDir, onRequest },
    });
    onRequest(); // its idle time starts now
    return { ok: true, url: mine.server.url, note: entry.note };
  }

  function end(key: string): Promise<void> {
    const preview = running.get(key);
    if (preview === undefined) return Promise.resolve();
    running.delete(key);
    // It may still be starting: wait for that, so that no server is left behind.
    const done = preview.result.then(() => preview.server?.stop()).finally(() => stopping.delete(done));
    stopping.add(done);
    return done;
  }

  const idleCheck = setInterval(
    () => {
      for (const [key, preview] of running) {
        // One that is still opening is not idle.
        if (preview.server !== null && Date.now() - preview.lastUsed >= idleMs) void end(key);
      }
    },
    Math.min(idleMs, 60_000),
  );
  idleCheck.unref();

  const keyOf = (projectDir: string, commit: string) => `${commit} ${projectDir}`;

  function start(projectDir: string, commit: string, changed: string[] = []): Promise<PreviewResult> {
    if (closed) return Promise.resolve(CLOSING);
    const key = keyOf(projectDir, commit);
    const known = running.get(key);
    if (known !== undefined) {
      known.lastUsed = Date.now();
      return known.result;
    }
    if (running.size >= maxPreviews) {
      const [oldest] = [...running].sort(([, a], [, b]) => a.lastUsed - b.lastUsed);
      void end(oldest![0]);
    }
    const mine: Running = { lastUsed: Date.now(), server: null, result: Promise.resolve(FAILED) };
    mine.result = open(projectDir, commit, changed, mine)
      .catch((err: unknown) => {
        console.error(`could not open a preview: ${err instanceof Error ? err.message : String(err)}`);
        return FAILED;
      })
      .then((result) => {
        // Nothing runs, so it takes no place, and a next try looks again.
        if (!result.ok && running.get(key) === mine) running.delete(key);
        // Stopped while it was starting.
        return result.ok && running.get(key) !== mine ? FAILED : result;
      });
    running.set(key, mine);
    return mine.result;
  }

  async function stopAll(): Promise<void> {
    closed = true;
    clearInterval(idleCheck);
    for (const key of [...running.keys()]) void end(key);
    await Promise.all(stopping);
  }

  return { start, stop: (projectDir, commit) => end(keyOf(projectDir, commit)), stopAll };
}
