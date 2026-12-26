/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
import { mkdirSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { git, makeTempDir } from "../gate/test-helpers.ts";
import { listCommit } from "./commit-files.ts";
import { NOT_A_WEBSITE } from "./find-entry.ts";
import { findFile } from "./preview-server.ts";
import { createPreviews, type Previews, type PreviewsConfig } from "./previews.ts";
import { removeFolder } from "../remove-folder.ts";

const APP = "http://127.0.0.1:4317";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, 0x00, 0x0d, 0x0a, 0x80]); // no valid text
const FILES: Record<string, string | Buffer> = {
  "public/index.html": "<h1>hello</h1>",
  "public/app.js": 'import "../src/server/todo.js";',
  "public/a b/index.html": "sub",
  "src/server/todo.js": "export {}",
  "src/password.js": "code",
  "pic.png": PNG,
  ".env": "A=1",
  ".github/x.json": "{}",
  "credentials.json": "{}",
  "deploy.pem": "x",
  "tool.exe": "x",
};

let repo: string;
let previews: Previews;
let made: Previews[];

function write(name: string, text: string | Buffer) {
  mkdirSync(dirname(join(repo, name)), { recursive: true });
  writeFileSync(join(repo, name), text);
}
function commit(files: Record<string, string | Buffer> = {}): string {
  for (const [name, text] of Object.entries(files)) write(name, text);
  git(repo, "add", "--all", "--force");
  git(repo, "commit", "--allow-empty", "-m", "x");
  return git(repo, "rev-parse", "HEAD");
}
function make(config: Partial<PreviewsConfig> = {}): Previews {
  const one = createPreviews({ appOrigins: [APP], ...config });
  made.push(one);
  return one;
}
beforeEach(() => {
  repo = makeTempDir("preview-");
  git(repo, "init", "-b", "main");
  git(repo, "config", "core.autocrlf", "false");
  made = [];
  previews = make();
});
afterEach(async () => {
  await Promise.all(made.map((one) => one.stopAll()));
  removeFolder(repo);
});

type Answer = { status: number; headers: Record<string, unknown>; body: Buffer };
// Sends the path exactly as given; fetch would tidy it up first, and may not set the Host.
function ask(url: string, path?: string, options: { method?: string; headers?: object } = {}) {
  const { port, host, pathname } = new URL(url);
  return new Promise<Answer>((resolve, reject) => {
    const headers = { host, ...options.headers };
    const settings = { host: "127.0.0.1", port, path: path ?? pathname, method: options.method, headers };
    const req = request({ ...settings, agent: false }, (res) => {
      const parts: Buffer[] = [];
      res.on("data", (part: Buffer) => parts.push(part));
      const done = () => ({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(parts) });
      res.on("end", () => resolve(done()));
    });
    req.on("error", reject).end();
  });
}
async function open(id: string, from = previews): Promise<string> {
  const result = await from.start(repo, id);
  if (!result.ok) throw new Error(result.reason);
  return result.url;
}

describe("what is served", () => {
  test("the files of the commit, byte for byte, and nothing newer", async () => {
    const id = commit(FILES);
    write("public/index.html", "changed later");
    write("public/new.html", "not in the commit");
    const url = await open(id);
    expect(url).toMatch(/^http:\/\/[0-9a-f]{48}\.localhost:\d+\/public\/index\.html$/);
    expect((await ask(url)).body.toString()).toBe("<h1>hello</h1>");
    expect((await ask(url, "/public/new.html")).status).toBe(404);
    expect((await ask(url, "/pic.png")).body).toEqual(PNG);
    expect((await ask(url, "/src/server/todo.js")).headers["content-type"]).toMatch(/^text\/javascript/);
    // As if public were the top folder, which many pages expect.
    expect((await ask(url, "/app.js?v=1")).status).toBe(200);
    expect((await ask(url, "/")).headers.location).toBe("/public/index.html");
    expect((await ask(url, "/public/a%20b")).headers.location).toBe("/public/a%20b/");
    expect((await ask(url, "/public/a%20b/")).body.toString()).toBe("sub");
  });

  test("no hidden, key-like or unknown file, link or other project", async () => {
    write("src/password.js", "code");
    const first = commit(FILES);
    const link = git(repo, "rev-parse", "HEAD:deploy.pem");
    git(repo, "update-index", "--add", "--cacheinfo", `120000,${link},link.html`);
    git(repo, "update-index", "--add", "--cacheinfo", `160000,${first},module.html`);
    git(repo, "commit", "-m", "links");
    const { files } = listCommit(repo, git(repo, "rev-parse", "HEAD"));
    expect([...files.keys()].sort()).toEqual(
      ["pic.png", "public/a b/index.html", "public/app.js", "public/index.html"].concat(
        ...["src/password.js", "src/server/todo.js"],
      ),
    );
  });

  test.each([
    ["/../x.js", null],
    ["/%2e%2e/x.js", null],
    ["/..%5cx.js", null],
    ["/X.JS", null],
    ["/x.js.", null],
    ["/x.js::$DATA", null],
    ["/x.js%00", null],
    ["/%zz", null],
    ["//x.js", null],
    ["http://evil.test/x.js", null],
    ["/__proto__", null],
    [`/${"a".repeat(3000)}`, null],
    ["/x.js#y", { file: "x.js" }],
  ])("the path %s", (path, expected) => {
    expect(findFile(path, new Map([["x.js", 1]]), "index.html")).toEqual(expected);
  });
});

describe("who may ask", () => {
  test("only who knows the name, and only to read", async () => {
    const url = await open(commit(FILES));
    const { port } = new URL(url);
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `evil.test:${port}`]) {
      expect((await ask(url, undefined, { headers: { host } })).status).toBe(403);
    }
    expect((await ask(url, undefined, { method: "POST" })).status).toBe(405);
    expect((await ask(url, undefined, { headers: { "service-worker": "script" } })).status).toBe(403);
    const head = await ask(url, undefined, { method: "HEAD" });
    expect([head.status, head.headers["content-length"], head.body.length]).toEqual([200, "14", 0]);
  });

  test("the headers keep the page to itself, also on errors", async () => {
    const url = await open(commit(FILES));
    for (const { headers } of [await ask(url), await ask(url, "/nothing")]) {
      expect(headers).toMatchObject({
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "cache-control": "no-store",
      });
      const policy = String(headers["content-security-policy"]);
      expect(policy).toContain("default-src 'none'");
      expect(policy).toContain(`frame-ancestors 'self' ${APP};`);
      expect(policy).toMatch(/sandbox allow-scripts allow-same-origin allow-forms$/);
      expect(policy).not.toMatch(/https|\*/);
    }
  });

  test("the app's address must be local, because it goes into a header", () => {
    for (const origin of ["https://evil.test", `${APP}; script-src *`]) {
      expect(() => createPreviews({ appOrigins: [origin] })).toThrow(/local/);
    }
    expect(() => createPreviews({ appOrigins: [] })).toThrow(/local/);
  });
});

const isUp = (url: string) =>
  new Promise<boolean>((resolve) => {
    const socket = connect(Number(new URL(url).port), "127.0.0.1");
    socket.on("connect", () => (socket.destroy(), resolve(true)));
    socket.on("error", () => resolve(false));
  });

describe("starting and stopping", () => {
  test("one per commit, also when asked twice at once", async () => {
    const id = commit(FILES);
    const [a, b] = await Promise.all([open(id), open(id)]);
    expect(a).toBe(b);
    await previews.stop(repo, id);
    expect(await isUp(a)).toBe(false);
    expect(await open(id)).not.toBe(a); // it can be opened again
  });

  test("a few at most: the one that was not used for longest ends", async () => {
    const few = make({ maxPreviews: 2 });
    const ids = [commit(FILES), commit(), commit()];
    const urls: string[] = [];
    for (const id of ids) {
      urls.push(await open(id, few));
      await new Promise((done) => setTimeout(done, 5));
      if (urls.length === 2) await open(ids[0]!, few); // used again
    }
    await vi.waitFor(async () => expect(await Promise.all(urls.map(isUp))).toEqual([true, false, true]));
  });

  test("ends when nobody looks at it", async () => {
    const url = await open(commit(FILES), make({ idleMs: 100 }));
    await vi.waitFor(async () => expect(await isUp(url)).toBe(false), 5000);
  });

  test("closing the app ends all, also one that is still starting", async () => {
    const id = commit(FILES);
    const url = await open(id);
    const other = previews.start(repo, commit());
    await previews.stopAll();
    expect(await isUp(url)).toBe(false);
    expect((await other).ok).toBe(false);
    expect((await previews.start(repo, id)).ok).toBe(false);
  });

  test("gives a reason in plain words, without paths", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const id = commit({ "main.c": "x" });
    expect(await previews.start(repo, id)).toEqual({ ok: false, reason: NOT_A_WEBSITE });
    for (const bad of ["HEAD", "--help", "0".repeat(40), git(repo, "rev-parse", "HEAD:main.c")]) {
      expect(await previews.start(repo, bad)).toEqual({
        ...{ ok: false, reason: "The preview could not be opened." },
      });
    }
    vi.restoreAllMocks();
  });
});
