/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by these tests */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { git } from "../gate/test-helpers.ts";
import { removeFolder } from "../remove-folder.ts";
import { checkFilesOf, hasCheckScript } from "./check-scripts.ts";
import { commitAll, type Files } from "./plan-test-helpers.ts";

let projectDir: string;
beforeEach(() => {
  projectDir = realpathSync.native(mkdtempSync(join(tmpdir(), "check-scripts-")));
  git(projectDir, "init", "-q");
});
afterEach(() => removeFolder(projectDir));

const pkg = (scripts: unknown, more = {}) => JSON.stringify({ scripts, ...more }, null, 2);
const named = (scripts: unknown, files: string[], others: Files = {}) => {
  const commit = commitAll(projectDir, { "package.json": pkg(scripts), ...others });
  return checkFilesOf({ projectDir }, commit, files);
};

it("finds the files that the check command and the scripts it calls name", () => {
  const scripts = {
    precheck: "node ./first.mjs",
    check: "npm run lint && npm test && tools\\scan.exe --rules=tools/rules.toml",
    lint: 'eslint . --rulesdir "tools/rules" && npm run check', // a circle
    test: "cd web && node Run-Tests",
    posttest: "bash ci/after.sh",
    build: "node build.mjs", // not part of the check
  };
  const risky = ["first.mjs", "web/run-tests.js", "tools/scan.exe", "tools/rules.toml", "web/first.mjs"];
  const harmless = [
    "build.mjs",
    "api/run-tests.js",
    "src/lint.ts",
    "tools/rules/a.js",
    "after.sh",
    "src/first.mjs.txt",
  ];
  expect(named(scripts, [...harmless, ...risky, "ci/after.sh"]).sort()).toEqual(
    [...risky, "ci/after.sh"].sort(),
  );
});

it.each([[null], [{}], [{ check: 5 }], ["check"], [undefined]])("names nothing for scripts %j", (scripts) => {
  expect(named(scripts, ["check.mjs"])).toEqual([]);
});

it("keeps the scripts in sight, however many other files there are", () => {
  const many = Array.from({ length: 40 }, (_, n) => `a${n}.config.js`);
  expect(named({ check: "node deep/in/check.mjs" }, [...many, "deep/in/check.mjs"])[0]).toBe(
    "deep/in/check.mjs",
  );
});

describe("scripts of other packages", () => {
  const web = { "packages/web/package.json": pkg({ check: "node tools/check.mjs", test: "node tools/run" }) };
  it.each([
    ["npm run check -w packages/web", "packages/web/tools/check.mjs"],
    ["npm run test --workspaces", "packages/web/tools/run.mjs"],
    ["cd packages/web && npm test", "packages/web/tools/run.js"],
    ["npm --prefix packages/web t", "packages/web/tools/run.ts"],
    ["pnpm -r test", "Packages/Web/Tools/Run.JS"],
  ])("%s names %s", (check, file) => {
    // The same file elsewhere is not the one that runs.
    expect(named({ check }, [file, "packages/api/tools/run.mjs", "tools/run.mjs"], web)).toEqual([file]);
  });

  it("a path that leads out of the package", () => {
    const others = { "a/b/package.json": pkg({ check: "node ../../tools/check.mjs" }) };
    expect(named({}, ["tools/check.mjs", "a/tools/check.mjs"], others)).toEqual(["tools/check.mjs"]);
  });

  it("goes on when one of them is broken, or no object", () => {
    const others = {
      "a/package.json": "{ broken",
      "b/package.json": "null",
      "c/package.json": "[]",
      "d/package.json": "",
      "e/package.json": `\uFEFF${pkg({ check: "node e.mjs" })}`,
      "f/package.json": pkg({ check: "node f.mjs" }).replaceAll("\n", "\r\n"),
    };
    const files = ["a/x.mjs", "e/e.mjs", "f/f.mjs"];
    expect(named({ check: "npm test" }, files, others)).toEqual(["e/e.mjs", "f/f.mjs"]);
  });
});

it.each([
  ["npm t", "run.mjs"],
  ["run-s test:*", "a.mjs"],
  ["run-p *:one", "a.mjs"],
  ['concurrently "npm:test:*"', "a.mjs"],
  ["cd web && node run", "web/run.js"],
  ["cd web && cd tools && node run", "web/tools/run.js"],
  ['bash -c "cd web && node run"', "web/run.js"],
  ["cd /d web && node .", "web/index.js"],
  ["node scripts", "scripts/index.js"],
  ["node ./scripts/", "scripts/index.mjs"],
  ["node --no-warnings .", "index.js"],
  ["node tool", "tool/lib/main.js"], // its package.json says so
  ["node scripts/../check.mjs", "check.mjs"],
  ["node scripts//check.mjs", "scripts/check.mjs"],
  ['node "my scripts/check.mjs"', "my scripts/check.mjs"],
  ["node 'my scripts\\check'", "my scripts/check.mjs"],
  ["tools\\check", "tools/check.cmd"],
  ["tools\\check", "tools/check.bat"],
  ["tools\\check", "tools/check.ps1"],
])("%s names %s", (check, file) => {
  const scripts = { check, test: "node run.mjs", "test:one": "node a.mjs" };
  const others = { "tool/package.json": pkg({}, { main: "./lib/main" }) };
  expect(named(scripts, [file, "src/index.ts", "src/other.ts"], others)).toEqual([file]);
});

// If ordinary work counted, the user would have to accept every step, and "auto" would be worth nothing.
describe("ordinary work in ordinary projects does not count", () => {
  const files = [
    ...["index.ts", "index.html", "README.md", "docs/setup.md", "src/index.ts", "src/app.ts", "src/run.ts"],
    ...["src/lint.ts", "src/test/helpers.ts", "src/app.test.ts", "test/app.test.ts", "tests/index.test.ts"],
    ...["__tests__/app.js", "src/setup.test.ts", "src/setup.ts", "src/__snapshots__/app.test.ts.snap"],
    ...["packages/web/index.ts", "packages/web/src/index.ts", "packages/web/src/App.tsx", "scripts/seed.mjs"],
    ...["packages/web/src/App.test.tsx", "packages/web/test/app.test.ts", "packages/api/src/check/index.ts"],
    ...["packages/api/src/make.ts", "src/agents/index.ts", "src/gemini.ts", "src/opencode/client.ts"],
  ];
  const inPackages = {
    "packages/web/package.json": pkg({
      ...{
        dev: "vite",
        build: "tsc -b && vite build",
        test: "vitest run",
        lint: "eslint . --max-warnings=0",
      },
      ...{ start: "node src/index.ts", typecheck: "tsc --noEmit -p ." },
    }),
    "packages/api/package.json": pkg(
      { test: "node --test", lint: "eslint src", start: "node ." },
      { main: "src/app.ts" },
    ),
  };
  it.each([
    [{ check: "vitest run" }],
    [{ check: "npm run typecheck && npm run lint && npm test", typecheck: "tsc --noEmit", lint: "eslint ." }],
    [{ check: "npm run test -w packages/web" }],
    [{ check: "npm run lint --workspaces --if-present && npm run test --workspaces && npm run build -ws" }],
    [{ check: "turbo run typecheck lint test build", test: "turbo run test", start: "node ." }],
    [{ check: "run-s lint:* test", "lint:js": "eslint src test", "lint:css": "prettier --check src" }],
    [{ check: "node --max-old-space-size=4096 node_modules/eslint/bin/eslint.js src && jest" }],
    [{ check: 'eslint "src/**/*.ts" && node --test "test/**/*.test.ts" && mocha -r tsx test/**/*.ts' }],
    [{ check: "tsc -p packages/web && cd packages/web && vitest run src" }],
  ])("%j", (scripts) => {
    expect(named({ test: "vitest run", ...scripts }, files, inPackages)).toEqual([]);
  });
});

it("package.json as it was before the work counts, and a new one is in the list itself", () => {
  const before = commitAll(projectDir, { "package.json": pkg({ check: "npm run check -w a" }) });
  const withA = commitAll(projectDir, { "a/package.json": pkg({ check: "node a.mjs" }) });
  commitAll(projectDir, { "a/package.json": pkg({ check: "echo ok" }) });
  const files = ["a/a.mjs", "a/package.json"];
  expect(checkFilesOf({ projectDir }, withA, files).sort()).toEqual(files);
  expect(checkFilesOf({ projectDir }, before, files)).toEqual(["a/package.json"]);
});

it("many packages are read at once, and with too many scripts everything goes to the user", () => {
  const many = Object.fromEntries(
    Array.from({ length: 1500 }, (_, n) => [`p${n}/package.json`, pkg({ test: `node t${n}.mjs` })]),
  );
  const files = ["p7/t7.mjs", "p8/src/a.ts", "p1499/t1499.mjs"];
  expect(named({ check: "npm test -ws" }, files, many)).toEqual(["p7/t7.mjs", "p1499/t1499.mjs"]);

  const long = "y ".repeat(4500);
  const large = pkg(Object.fromEntries(Array.from({ length: 120 }, (_, n) => [`s${n}`, long])));
  for (const text of [large, pkg({ x: long.repeat(2) })]) {
    expect(named({ check: "vitest run" }, ["src/a.ts"], { "big/package.json": text })).toEqual([
      expect.stringMatching(/^\(not known: .*too many or too long scripts/),
    ]);
  }
  expect(checkFilesOf({ projectDir }, git(projectDir, "rev-parse", "HEAD"), [])).toEqual([]);
}, 120_000); // it makes 1500 folders: 25 to 35 seconds on a Windows test computer

it.runIf(process.platform !== "win32")("strange folder names do no harm", () => {
  const strange = ["a\nb", "a:b", "--x", "$(x)", "ä ö", "*"];
  const others = strange.map((name) => [`${name}/package.json`, pkg({ check: "node in/x.mjs" })]);
  const files = strange.map((name) => `${name}/in/x.mjs`);
  expect(named({}, files, Object.fromEntries(others) as Files)).toHaveLength(files.length);
});

it("a package.json that git cannot read is an error, not a no", () => {
  const commit = commitAll(projectDir, {
    "package.json": pkg({}),
    "a/package.json": pkg({ check: "node a" }),
  });
  const blob = git(projectDir, "rev-parse", `${commit}:a/package.json`);
  rmSync(join(projectDir, ".git", "objects", blob.slice(0, 2), blob.slice(2)));
  expect(() => checkFilesOf({ projectDir }, commit, ["a/a.js"])).toThrow(/git grep failed/);
});

it("looks only at the top folder for whether there is a check", () => {
  const first = commitAll(projectDir, { "a/package.json": pkg({ check: "node a" }) });
  expect(hasCheckScript({ projectDir }, first)).toBe(false);
  const second = commitAll(projectDir, { "package.json": pkg({ check: "node a" }) });
  expect(hasCheckScript({ projectDir }, second)).toBe(true);
});
