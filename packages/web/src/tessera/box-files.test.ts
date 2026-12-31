import { describe, expect, test } from "vitest";
import { findFiles, mentionAt, mentionOf, toBoxFiles } from "./box-files.ts";

const boxFiles = (files: string[], newFiles: string[] = []) => toBoxFiles({ files, newFiles });
const SHOP = boxFiles(
  [
    ...[".gitignore", "README.md", "index.html", "package.json", "src/app.js", "src/home.css", "src/home.js"],
    ...["docs/my notes.txt", "src/pages/HomePage.tsx", "src/pages/checkout.js", "src/parts/Größe.js"],
  ],
  ["new.txt", "drafts/idea.md", "src/later.js"],
);
const found = (typed: string, files = SHOP) => findFiles(files, typed).map(({ path }) => path);

describe("the list of files", () => {
  test("begins at the top of the project: folders, files, what is not committed, dot files", () => {
    expect(found("").slice(0, 8)).toEqual([
      ...["docs/", "src/", "index.html", "package.json", "README.md", "drafts/", "new.txt", ".gitignore"],
    ]);
  });

  test("a folder is only new when all in it is", () => {
    const isNew = new Map(SHOP.map((file) => [file.path, file.isNew]));
    expect([isNew.get("src/"), isNew.get("src/later.js")]).toEqual([false, true]);
    expect([isNew.get("drafts/"), isNew.get("drafts/idea.md")]).toEqual([true, true]);
  });

  test("knows the name and the folder of each", () => {
    const file = SHOP.find(({ path }) => path === "src/pages/checkout.js");
    expect(file).toMatchObject({ name: "checkout.js", folder: "src/pages/", isFolder: false });
    const folder = SHOP.find(({ path }) => path === "src/pages/");
    expect(folder).toMatchObject({ name: "pages/", folder: "src/", isFolder: true });
    expect(SHOP.find(({ path }) => path === "src/")).toMatchObject({ name: "src/", folder: "" });
  });
});

describe("finding a file", () => {
  test("the name counts more than its folder, and its beginning most", () => {
    expect(found("home")).toEqual(["src/home.js", "src/home.css", "src/pages/HomePage.tsx"]);
    expect(found("notes")[0]).toBe("docs/my notes.txt");
    expect(found("out")).toEqual(["src/pages/checkout.js"]);
    expect(found("pa")).not.toContain("src/app.js"); // a "p" and an "a" somewhere are not enough
    expect(found("pages").slice(0, 2)).toEqual(["src/pages/", "src/pages/checkout.js"]);
    // The Lead cannot read the shorter one yet.
    expect(found("menu", boxFiles(["src/menu-page.js"], ["menu.txt"]))).toEqual([
      "src/menu-page.js",
      "menu.txt",
    ]);
  });

  test("the first letters of the words, or letters left out, are enough", () => {
    expect(found("hp")[0]).toBe("src/pages/HomePage.tsx");
    expect(found("mn")[0]).toBe("docs/my notes.txt");
    expect(found("hmjs")[0]).toBe("src/home.js");
    expect(found("srcapp")).toEqual(["src/app.js"]);
    expect(found("idxhtml")).toEqual(["index.html"]);
  });

  test("a path can be typed too, also as on Windows", () => {
    expect(found("src/ho").slice(0, 2)).toEqual(["src/home.js", "src/home.css"]);
    expect(found("src\\pages\\")[0]).toBe("src/pages/");
    expect(found("./README.md")).toEqual(["README.md"]);
    expect(found("/index")).toEqual(["index.html"]);
  });

  test("capitals and accents do not matter", () => {
    expect(found("grosse")).toEqual([]);
    expect(found("GROßE")).toEqual(["src/parts/Größe.js"]);
    expect(found("readme")).toEqual(["README.md"]);
  });

  test("what fits nothing finds nothing, so the message is sent as it is", () => {
    expect(found("everyone", boxFiles(["src/more/a-very-long-name.js"]))).toEqual([]);
    for (const typed of ["everyone", "xyz", "README.md.", "index.html,", "home?"]) {
      expect(found(typed)).toEqual([]);
    }
  });
});

describe("in the message", () => {
  const at = (text: string) => mentionAt(text, text.length);
  test("an @ at the beginning or after a space begins a name", () => {
    expect(at("@")).toEqual({ start: 0, typed: "" });
    expect(at("look at @src/ho")).toEqual({ start: 8, typed: "src/ho" });
    expect(at("first\n@a")).toEqual({ start: 6, typed: "a" });
    expect(at("@a.js and @src/@types/b")).toEqual({ start: 10, typed: "src/@types/b" });
    expect(at('see @"my no')).toEqual({ start: 4, typed: "my no" });
    expect(mentionAt("@home is nice", 3)).toEqual({ start: 0, typed: "ho" });
  });

  test("no other one does", () => {
    for (const text of ["", "a", "me@example.com", "@a ", "5 @ 3", '@"my notes.txt"', '@"a" b', "x@"]) {
      expect(at(text)).toBeNull();
    }
  });

  test("a name with a space or a quote is put in quotes, and is found again there", () => {
    expect(mentionOf("src/a.js")).toBe("@src/a.js");
    expect(mentionOf("src/pages/")).toBe("@src/pages/");
    expect(mentionOf("docs/my notes.txt")).toBe('@"docs/my notes.txt"');
    expect(mentionOf('a"b.txt')).toBe('@"a\\"b.txt"');
    expect(mentionOf("größe/日本.md")).toBe("@größe/日本.md");
  });
});

describe("speed", () => {
  const WORDS = ["button", "page", "home", "list", "user", "order", "chat", "view", "store", "table"];
  const word = (n: number) => WORDS[n % WORDS.length]!;
  const many = Array.from(
    { length: 5000 },
    (_, i) => `packages/${word(i)}/src/${word(i >> 3)}/${word(i >> 6)}-${word(i >> 2)}-${i}.tsx`,
  );
  // The best of a few: another program can be in the way of one.
  const fastest = (work: () => void) =>
    Math.min(
      ...Array.from({ length: 15 }, () => {
        const start = performance.now();
        work();
        return performance.now() - start;
      }),
    );

  test("5000 names are searched while somebody types", () => {
    const files = boxFiles(many);
    expect(files.length).toBeGreaterThan(5000);
    for (const typed of ["", "p", "home", "homechat", "pkgbtnlist", "srcvwtbl", "zzz"]) {
      expect(fastest(() => findFiles(files, typed))).toBeLessThan(20);
    }
  });

  test("an odd message does not hold up the typing", () => {
    for (const odd of ['@"', " @", "@", ' @"a', "/"]) {
      const text = odd.repeat(8000 / odd.length);
      expect(fastest(() => mentionAt(text, text.length))).toBeLessThan(50);
    }
  });
});
