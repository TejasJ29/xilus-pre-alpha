import { describe, expect, test } from "vitest";
import { findEntry, NEEDS_BUILD, NEEDS_SERVER, NOT_A_WEBSITE, SERVER_NOTE } from "./find-entry.ts";

const look = (texts: Record<string, string>) =>
  findEntry({
    names: Object.keys(texts),
    servable: new Set(Object.keys(texts)),
    readText: async (path) => new Map(Object.entries(texts)).get(path)!,
  });
const page = "<h1>hi</h1>";
const vite = '<script type="module" src="/src/main.tsx"></script>';

describe("which page is shown first", () => {
  test.each([
    ["index.html", { "public/index.html": page, "index.html": page }],
    ["public/index.html", { "public/index.html": page, "public/app.js": "", "README.md": "" }],
    ["games/snake/index.html", { "games/snake/index.html": page, "games/snake/deep/index.html": page }],
    ["todo.html", { "todo.html": page }],
    // The sources need a build, but what was built is there too.
    ["dist/index.html", { "index.html": vite, "dist/index.html": page }],
  ])("%s", async (path, texts) => {
    expect(await look(texts as Record<string, string>)).toEqual({ ok: true, path, note: null });
  });

  test("says that the server part will not work", async () => {
    const texts = { "public/index.html": page, "package.json": '{"dependencies":{"express":"5"}}' };
    expect(await look(texts)).toEqual({ ok: true, path: "public/index.html", note: SERVER_NOTE });
  });
});

describe("why there is nothing to show", () => {
  test.each([
    ["a build is needed", NEEDS_BUILD, { "index.html": vite, "src/main.tsx": "" }],
    ["React's old template", NEEDS_BUILD, { "public/index.html": '<link href="%PUBLIC_URL%/x">' }],
    ["a server is needed", NEEDS_SERVER, { "package.json": '{"dependencies":{"next":"16"}}' }],
    ["Python with templates", NEEDS_SERVER, { "app.py": "", "templates/index.html": page }],
    ["no page at all", NOT_A_WEBSITE, { "main.c": "", "package.json": "not json" }],
    ["only pages of tests", NOT_A_WEBSITE, { "tests/index.html": page }],
    ["several pages and no first one", NOT_A_WEBSITE, { "a.html": page, "b.html": page }],
  ])("%s", async (_name, reason, texts) => {
    expect(await look(texts as Record<string, string>)).toEqual({ ok: false, reason });
  });
});

test("a page the plan made comes before the start page the project had already", async () => {
  const names = ["public/index.html", "public/quiz.html", "public/quiz.js", "about.html"];
  const entry = async (changed?: string[]) => {
    const found = await findEntry({ names, servable: new Set(names), readText: async () => "", changed });
    return found.ok ? found.path : found.reason;
  };
  expect(await entry()).toBe("public/index.html");
  expect(await entry(["public/quiz.js"])).toBe("public/index.html");
  expect(await entry(["public/quiz.html", "public/quiz.js"])).toBe("public/quiz.html");
  expect(await entry(["public/quiz.html", "public/index.html"])).toBe("public/index.html");
  expect(await entry(["../secret.html"])).toBe("public/index.html");
});
