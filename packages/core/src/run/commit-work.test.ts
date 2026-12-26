/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { git, makeTempDir } from "../gate/test-helpers.ts";
import { addWorktree, readGitLink } from "../worktree.ts";
import { checkFilesIn, commitWork } from "./commit-work.ts";
import { shortReason } from "./findings.ts";

describe("checkFilesIn", () => {
  it("finds package.json and .npmrc in any folder, whatever their case", () => {
    const risky = ["package.json", "a/b/PACKAGE.JSON", ".npmrc", "web/.NpmRc"];
    const harmless = ["xpackage.json", "package.json.bak", "npmrc", "package.json/a.ts"];
    expect(checkFilesIn([...harmless, ...risky])).toEqual([
      "package.json",
      ".npmrc",
      "web/.NpmRc",
      "a/b/PACKAGE.JSON", // the top folder first
    ]);
  });

  it("finds the other files that decide the checks, or that give agents and programs orders", () => {
    const risky = [
      ...[
        "package-lock.json",
        "npm-shrinkwrap.json",
        "yarn.lock",
        "pnpm-lock.yaml",
        "bun.lockb",
        ".yarnrc.yml",
      ],
      ...[".gitattributes", ".lfsconfig", ".gitmodules", ".gitleaks.toml", "CLAUDE.md", "docs/claude.md"],
      ...[".claude/settings.json", ".vscode/tasks.json", ".github/workflows/ci.yml", ".husky/pre-commit"],
      ...["web/.Husky/_/x", ".mcp.json", "tsconfig.json", "packages/a/tsconfig.build.json", "jsconfig.json"],
      ...["vitest.config.ts", "a/vitest.workspace.mts", "vite.config.js", "eslint.config.mjs", ".eslintrc"],
      ...[".eslintrc.json", ".prettierrc", ".prettierrc.yaml", ".prettierignore", "prettier.config.cjs"],
      ...[
        "jest.config.ts",
        "e2e/playwright.config.e2e.ts",
        "babel.config.json",
        ".mocharc.cjs",
        "turbo.json",
      ],
      ...["karma.conf.js", "bunfig.toml", "deno.json", "deno.jsonc", "web.tsconfig.json", "Makefile"],
      ...["pytest.ini", "tox.ini", "setup.cfg", "api/pyproject.toml", "tests/conftest.py"],
      ...["vitest.setup.ts", "jest-setup.js", "src/setupTests.ts", "test/setup.ts", "src/test/setup.ts"],
      ...["globalSetup.mts", "global-teardown.ts", "node_modules/vitest/vitest.mjs"],
      ...["AGENTS.override.md", "GEMINI.md", "opencode.json", "opencode.jsonc", ".opencode/agent/x.md"],
      ...[".codex/config.toml", ".gemini/settings.json", ".cursor/rules/x.mdc", ".cursorrules"],
    ];
    for (const file of risky) expect(checkFilesIn([file]), file).toEqual([file]);
    const harmless = [
      ...["src/config.ts", "src/lock.ts", "README.md", "claude.md.txt", "claude/x.ts", "github/x.yml"],
      ...["src/tsconfig.ts", "config.json", "src/vite.ts", "src/config/index.ts", "lock.json", "src/rc.ts"],
      ...["src/setup.ts", "src/setup.test.ts", "test/setup.test.ts", "src/global.ts", "src/makefile.ts"],
      ...["src/codex/a.ts", "opencode/a.ts", "gemini.ts", "docs/agents.txt", "src/conf.ts", "xtsconfig.json"],
    ];
    expect(checkFilesIn(harmless)).toEqual([]);
  });

  it("package.json and .npmrc come first, so many other files cannot push them out of the list", () => {
    const many = Array.from({ length: 30 }, (_, i) => `a${i}.config.js`);
    const listed = checkFilesIn([...many, "packages/a/package.json", "package.json"]);
    expect(listed.slice(0, 3)).toEqual(["package.json", "packages/a/package.json", "a0.config.js"]);
    expect(listed.at(-1)).toBe("(and 12 more)");
  });

  it("gives at most 20 and says how many more, with nothing that could hide text or add a line", () => {
    const many = Array.from({ length: 30 }, (_, i) => `p${i}/package.json`);
    expect(checkFilesIn([...many, "package.json"])).toEqual([
      "package.json",
      ...many.slice(0, 19),
      "(and 11 more)",
    ]);
    expect(checkFilesIn(["a\nb\u200b\u202e/package.json"])).toEqual(["a?b/package.json"]);
    expect(checkFilesIn([`${"x".repeat(500)}/package.json`])[0]!.length).toBeLessThan(260);
  });
});

it("refuses work with a real key in it, before it is in git, and says where but not what", () => {
  const root = makeTempDir("commit-");
  try {
    const [repo, worktreePath] = [join(root, "repo"), join(root, "trees", "w")];
    mkdirSync(join(root, "trees"));
    mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    git(repo, "commit", "-q", "--allow-empty", "-m", "base");
    const baseCommit = git(repo, "rev-parse", "HEAD");
    addWorktree(repo, worktreePath, "task/w", { worktreesRoot: join(root, "trees") }, baseCommit);
    const task = { id: "t", goal: "g", allowedFiles: ["a.ts"] };
    const input = { task, worktreePath, gitLink: readGitLink(worktreePath)!, baseCommit };
    const key = `ghp${"_"}q8Zr2Lw9Tn4Vb7Ks3Hd6Jf1Mx5Pc0GyRtUe`;
    writeFileSync(join(worktreePath, "a.ts"), `// first\nconst key = "${key}";\n`);
    const result = commitWork(input);
    expect(result).toMatchObject({
      ok: false,
      reason: expect.stringMatching(
        /^nothing was committed, .* real key or password in a\.ts line 2\. If it is secret, press Try again/,
      ) as unknown,
    });
    expect(JSON.stringify(result)).not.toContain(key);
    // As it reaches the log and the page.
    expect(shortReason(new Error(result.ok ? "" : result.reason))).toBe(result.ok ? "" : result.reason);
    expect(git(worktreePath, "rev-parse", "HEAD")).toBe(baseCommit);
    writeFileSync(join(worktreePath, "a.ts"), "const key = process.env.GITHUB_TOKEN;\n");
    expect(commitWork(input)).toMatchObject({ ok: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
