/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
// The keys here are made up, and put together so that no scanner takes this file for a leak.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { git as runGit } from "./git.ts";
import { findSecrets, SCAN_FLAGS, secretsText } from "./secret-scan.ts";
import { git, makeTempDir } from "./test-helpers.ts";

const RANDOM = "q8Zr2Lw9Tn4Vb7Ks3Hd6Jf1Mx5Pc0GyRtUe";
const KEYS = {
  anthropic: `sk-${"ant"}-api03-${RANDOM}`,
  openai: `sk-${"proj"}-${RANDOM}`,
  github: `ghp${"_"}${RANDOM}`,
  aws: `AKI${"A"}Q8ZR2LW9TN4VB7KS`,
  slack: `xox${"b"}-2847561930-${RANDOM}`,
};
const BEGIN = `-----BEGIN ${"RSA PRIVATE"} KEY-----`;
const DATA = "MIIEowIBAAKCAQEAq8Zr2Lw9Tn4Vb7Ks3Hd6Jf1Mx5Pc0GyRtUeWoIaSdFgHjKl";

let repo: string;
beforeEach(() => {
  repo = makeTempDir("scan-");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "commit", "-q", "--allow-empty", "-m", "base");
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

function write(files: Record<string, string | Buffer>): void {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    writeFileSync(join(repo, name), content);
  }
  git(repo, "add", "--all");
}
const scan = () =>
  findSecrets(runGit(repo, ["-c", "core.quotePath=false", "diff", "--cached", ...SCAN_FLAGS, "HEAD", "--"]));
const found = (text: string | Buffer, name = "a.ts") => {
  git(repo, "rm", "-rqf", "--ignore-unmatch", ".");
  write({ [name]: text });
  return scan().map(({ line }) => line);
};

describe("finds", () => {
  it.each(Object.entries(KEYS))("a key of %s, with its place", (_, key) => {
    write({ "src/my file é.ts": `one\ntwo\nconst k = "${key}";\n`, "b.ts": "fine\n" });
    expect(scan()).toEqual([{ file: "src/my file é.ts", line: 3 }]);
  });

  it("a private key, in a file of its own and in one line of JSON", () => {
    expect(found(`${BEGIN}\n${DATA}\n`, "server.txt")).toEqual([1]);
    expect(found(`x\n${BEGIN}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES\n\n${DATA}\n`)).toEqual([2]);
    expect(found(JSON.stringify({ private_key: `${BEGIN}\n${DATA}\n` }), "a.json")).toEqual([1]);
  });

  it("keys in odd files: UTF-16, binary, without a last line break, with a hidden character", () => {
    expect(found(Buffer.from(`\ufeffk=${KEYS.github}\r\n`, "utf16le"))).toEqual([1]);
    expect(found(Buffer.concat([Buffer.from([0, 255, 0, 1]), Buffer.from(` ${KEYS.github} `)]))).toEqual([1]);
    expect(found(KEYS.github)).toEqual([1]);
    expect(found(KEYS.anthropic.replace("ant", "a\u200bnt"))).toEqual([1]);
  });

  it("the right file and line when lines of a file look like git's own", () => {
    write({ "a.txt": "-- b/x\n@@ -1 +1 @@\n++ b/other.txt\nend\n" });
    git(repo, "commit", "-q", "-m", "a");
    write({ "a.txt": `++ b/wrong.txt\n@@ -9 +99,0 @@\n${KEYS.github}\n` });
    expect(scan()).toEqual([{ file: "a.txt", line: 3 }]);
  });

  it("passwords in .env files, but not in examples of them, references or public values", () => {
    const secret = "DB_PASSWORD=hunter2-hunter2\n";
    expect(found(`PORT=30000000\nexport ${secret}API_KEY="q8Zr2Lw9Tn"\n`, "web/.env.local")).toEqual([2, 3]);
    expect(found(secret, ".env.example")).toEqual([]);
    const harmless = "A_PASSWORD=\nB_TOKEN=$OTHER_TOKEN\nC_KEY=your-key-here\nVITE_MAP_KEY=q8Zr2Lw9Tn\n";
    expect(found(harmless, ".env")).toEqual([]);
  });
});

describe("leaves alone", () => {
  it.each([
    ["made-up keys", `sk-ant-example-${RANDOM} ghp_${"x".repeat(36)} AKIAIOSFODNN7EXAMPLE`],
    ["code about key blocks", `if (text.startsWith("${BEGIN}")) return "a private key";\nmore();\n`],
    ["names in a style sheet", ".sk-loading-spinner-container-large { color: red }"],
    ["hashes", `"integrity": "sha512-${RANDOM}${RANDOM}=="`],
    ["a key from the environment", "const apiKey = process.env.API_KEY; // password: ask the user"],
  ])("%s", (_, text) => {
    expect(found(text)).toEqual([]);
  });

  it("a key that was there before, also when it moves to another file", () => {
    write({ "a.ts": `const old = "${KEYS.aws}";\n` });
    git(repo, "commit", "-q", "-m", "old");
    write({ "a.ts": "", "b.ts": `export const old = "${KEYS.aws}";\n` });
    expect(scan()).toEqual([]);
    write({ "b.ts": `const old = "${KEYS.aws}", other = "${KEYS.github}";\n` });
    expect(scan()).toEqual([{ file: "b.ts", line: 1 }]);
  });
});

describe("private keys and passwords that were there before", () => {
  const block = (data: string) => `${BEGIN}\n${data}\n-----END ${"RSA PRIVATE"} KEY-----\n`;
  const OTHER = DATA.split("").reverse().join("");
  const commit = (files: Record<string, string>) => {
    write(files);
    git(repo, "commit", "-q", "-m", "old");
  };

  it("another private key in place of an old one is new, the same one in another file is not", () => {
    commit({ "old.pem": block(DATA) });
    write({ "old.pem": "", "new.pem": block(DATA) });
    expect(scan()).toEqual([]);
    write({ "new.pem": block(OTHER) });
    expect(scan()).toEqual([{ file: "new.pem", line: 1 }]);
  });

  it("a password in .env whose line only looks changed", () => {
    const line = "DB_PASSWORD=hunter2-hunter2";
    commit({ ".env": line });
    for (const text of [`${line}\nPORT=3000\n`, `${line}\r\n`, `${line} # the old one\n`]) {
      expect(found(text, ".env"), text).toEqual([]);
    }
    expect(found(`${line}\n`, "web/.env.local")).toEqual([]); // the old file is gone, so it moved
    expect(found("DB_PASSWORD=another-hunter3\n", ".env")).toEqual([1]);
  });
});

describe("what the user allowed", () => {
  const values = (text: string, name = "a.ts") => {
    write({ [name]: text });
    return scan().flatMap((secret) => secret.values);
  };
  const block = (...lines: string[]) =>
    [`-----BEGIN ${"OPENSSH PRIVATE"} KEY-----`, ...lines, `-----END ${"OPENSSH PRIVATE"} KEY-----`].join(
      "\n",
    );

  it("a private key counts with all its data: the first line is the same in many", () => {
    const [one] = values(block(DATA, `${RANDOM}A`, "Zz9="));
    const [two] = values(block(DATA, `${RANDOM}B`, "Zz9="));
    expect(one).toBe(`${DATA}${RANDOM}AZz9=`);
    expect(two).not.toBe(one);
    // The same key in one line of code, and in other lines.
    const inCode = block(DATA, `${RANDOM}A`, "Zz9=").replaceAll("\n", "\\n");
    expect(values(`const key = "${inCode}";`)).toEqual([one]);
    expect(values(block(`${DATA}${RANDOM}`, "AZz9="))).toEqual([one]);
    // Two in a row are two.
    expect(values(`${block(DATA, "1111")}\n${block(DATA, "2222")}\n`)).toEqual([
      `${DATA}1111`,
      `${DATA}2222`,
    ]);
  });

  it("every key in a line counts, not only the first", () => {
    const [a, b] = [block(DATA, "1111"), block(DATA, "2222")].map((key) => key.replaceAll("\n", "\\n"));
    const both = `{"a":"${a}","b":"${b}"}`;
    expect(values(both, "a.json")).toEqual([`${DATA}1111`, `${DATA}2222`]);
    // The second one goes on in the next lines, and a third one begins where it ends.
    const long = `"${a}" ${block(DATA, "2222")} ${block(DATA, "3333")}`;
    expect(values(long, "a.json")).toEqual([`${DATA}1111`, `${DATA}2222`, `${DATA}3333`]);
    // The first one was there before.
    write({ "a.json": `{"a":"${a}"}` });
    git(repo, "commit", "-q", "-m", "a");
    expect(values(both, "a.json")).toEqual([`${DATA}2222`]);
  });

  it("a block without data is no key, whatever follows it", () => {
    expect(values(`const empty = "${block().replaceAll("\n", "")}"; // ${DATA}`)).toEqual([]);
  });

  it("a password counts to its end", () => {
    const of = (text: string) => values(`DB_PASSWORD=${text}\n`, ".env");
    expect(of("hunter2-hunter2#A")).toEqual(["hunter2-hunter2#A"]);
    expect(of(`"hunter2-hunter2 and more" # mine`)).toEqual(["hunter2-hunter2 and more"]);
    expect(of(`"hunter2-hunter2\\"A"`)).toEqual([`hunter2-hunter2\\"A`]);
    expect(of(`'hunter2-hunter2'"'"'A' # mine`)).toEqual([`'hunter2-hunter2'"'"'A'`]);
    expect(of(`"hunter2-hunter2\\" #A"`)).toEqual([`hunter2-hunter2\\" #A`]);
    expect(of("hunter2-hunter2 and more # mine")).toEqual(["hunter2-hunter2 and more"]);
  });

  it("does not ask for ever: asking is slow", () => {
    const keys = Array.from({ length: 3000 }, (_, i) => `${KEYS.github.slice(0, -4)}${1000 + i}`);
    write({ "a.ts": keys.join("\n") });
    let asked = 0;
    const text = runGit(repo, ["diff", "--cached", ...SCAN_FLAGS, "HEAD", "--"]);
    const left = findSecrets(text, (value) => ++asked > 0 && value === keys[0]);
    expect(left).toHaveLength(2999);
    expect(asked).toBe(12);
  });
});

it("finds a key after a lone \\r, and the right file whatever the user's git settings are", () => {
  expect(found(`x=1\r${KEYS.github}\ry`)).toEqual([1]);
  const many = Array.from({ length: 9 }, (_, i) => `line ${i}`);
  write({ "a.txt": many.join("\n"), "web/.env": "A=1\n" });
  git(repo, "commit", "-q", "-m", "old");
  git(repo, "config", "diff.interHunkContext", "20");
  git(repo, "config", "diff.noprefix", "true");
  write({
    "a.txt": many.map((text, i) => (i % 4 === 0 ? `${text}!` : text)).join("\n"),
    "web/.env": "A=1\nDB_PASSWORD=hunter2-hunter2\n",
  });
  expect(scan()).toEqual([{ file: "web/.env", line: 2 }]);
});

it("leaves tokens alone that say they are examples, or are made for web pages", () => {
  const token = (payload: object) => {
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    return `${part({ alg: "HS256", typ: "JWT" })}.${part(payload)}.${RANDOM}`;
  };
  expect(found(token({ sub: "1234567890" }))).toEqual([]);
  expect(found(token({ iss: "supabase", role: "anon" }))).toEqual([]);
  expect(found(token({ iss: "supabase", role: "service_role" }))).toEqual([1]);
});

it("the text names at most three places and never the key", () => {
  write({ [`${KEYS.github}.ts`]: `${KEYS.aws}\n`.repeat(5) });
  const text = secretsText(scan());
  expect(text).toMatch(/line 1, .*line 2, .*line 3 and 2 more$/);
  for (const key of Object.values(KEYS)) expect(text).not.toContain(key);
});

it("a long file does not hold up the app", () => {
  const diff = (line: string, count: number) =>
    `+++ b/a.js\n@@ -0,0 +1,${count} @@\n${`+${line}\n`.repeat(count)}`;
  const texts = [diff("const a = 'sk-abc eyJ-eyJ-eyJ';", 100_000), diff("sk-eyJ-xoxb-".repeat(250_000), 1)];
  const keys = `${`AKI${"A"}Q8ZR2LW9TN4VB7KS `.repeat(10_000)}${"x".repeat(1024 * 1024)}`;
  for (const text of [diff(keys, 1), ...texts, diff("-----BEGIN PRIVATE KEY-----", 50_000)]) {
    const started = performance.now();
    findSecrets(text);
    expect(performance.now() - started).toBeLessThan(2000);
  }
});
