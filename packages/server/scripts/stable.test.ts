/* eslint-disable security/detect-non-literal-fs-filename -- temporary folders made by these tests */
// The starter of the stable version, with a small fake app (test-fake-app.mjs) in its place, and once
// with the real one.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, test, vi, type TestContext } from "vitest";
import { lockDataDir } from "../../core/src/storage/db.ts";
import { backupFile, takeDataLock } from "./stable-database.mjs";
import {
  finishVersion,
  makeReleaseDirs,
  readSwitch,
  TOOL_FILES,
  versionDir,
  writeSwitch,
} from "./stable-files.mjs";
import { isAlive, Project, type Program } from "./test-helpers.ts";

vi.setConfig({ testTimeout: 240_000 });

// The tests run side by side, so each has its own clean-up.
function project({ onTestFinished }: TestContext): Project {
  const p = new Project();
  onTestFinished(() => p.remove());
  return p;
}

const state = (p: Project) => readSwitch(p.paths).state!;

async function until(what: () => boolean, program: Program, ms = 60_000): Promise<void> {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error(`did not happen in time. Output so far:\n${program.output()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
const says = (program: Program, text: string) => until(() => program.output().includes(text), program);

// Every file below a folder that holds this text.
function filesWith(dir: string, text: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => {
      try {
        return readFileSync(file).includes(text);
      } catch (err) {
        // Lock journals and files that are just being replaced come and go.
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw err;
      }
    });
}

describe.concurrent("npm run stable", () => {
  test("starts the current version with the project's own folders, and Ctrl+C ends everything", async (t) => {
    const { expect } = t;
    const p = project(t);
    await p.makeCurrent(p.addVersion(1), null);
    const app = p.stable({}, { ACR_PLAN_MODEL: "sonnet" });
    // The token gets to the terminal, and nowhere else.
    await says(app, "/#token=SECRET-v1-TOKEN");
    await says(app, `project ${join(p.root, "sandbox", "hello-repo")} model sonnet`);
    expect(filesWith(p.root, "SECRET-v1")).toEqual([]);
    await until(() => state(p).confirmed, app);
    expect(p.log()).toEqual(["start v1"]); // in <project>/data
    const pid = p.pidOf("v1");
    app.interrupt();
    expect((await app.ended).code).toBe(0);
    expect(p.log()).toEqual(["start v1", "stop v1"]);
    expect(isAlive(pid)).toBe(false);
  });

  test("changes to a new release only when nothing runs, and says that it waits", async (t) => {
    const { expect } = t;
    const p = project(t);
    const one = p.addVersion(1);
    await p.makeCurrent(one, null);
    const app = p.stable();
    await until(() => state(p).confirmed, app);
    writeFileSync(join(p.data, "busy"), "");
    const two = p.addVersion(2);
    await p.makeCurrent(two, one);
    await says(app, "Waiting: 1 task still running");

    // Taken back while it waits: the app just goes on, also when it becomes idle.
    writeSwitch(p.paths, { ...state(p), kind: "rollback", current: one, previous: null, confirmed: true });
    await says(app, "Release 1 is current again; the app keeps running.");
    rmSync(join(p.data, "busy"));
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(p.log()).toEqual(["start v1"]);

    writeFileSync(join(p.data, "busy"), "");
    await p.makeCurrent(two, one);
    await until(() => app.output().split("Waiting: 1 task").length === 3, app);
    expect(p.log()).toEqual(["start v1"]);
    rmSync(join(p.data, "busy"));
    await says(app, "/#token=SECRET-v2-TOKEN");
    expect(p.log()).toEqual(["start v1", "stop v1", "start v2"]);
    await until(() => state(p).confirmed, app);
  });

  test("a version whose files were changed is not started, and it says what helps", async (t) => {
    const { expect } = t;
    const p = project(t);
    const [one, two] = [p.addVersion(1), p.addVersion(2)];
    await p.makeCurrent(two, one, { confirmed: true });
    const file = join(versionDir(p.paths, two), "packages", "server", "src", "main.ts");
    writeFileSync(file, `${readFileSync(file, "utf8")}\n// planted`);
    const { code, output } = await p.stable().ended;
    expect(code, output).toBe(1);
    expect(output).toMatch(/Release 2 is not running: packages.server.src.main\.ts was changed/);
    expect(output).toContain("npm run release");
    expect(output).toContain("npm run rollback");
    expect(p.log()).toEqual([]);
  });

  test("a rollback does not wait for a running agent", async (t) => {
    const { expect } = t;
    const p = project(t);
    const [one, two] = [p.addVersion(1), p.addVersion(2)];
    await p.makeCurrent(two, one, { confirmed: true });
    const app = p.stable();
    await says(app, "SECRET-v2-TOKEN");
    writeFileSync(join(p.data, "busy"), "");
    const back = await p.rollback("--yes").ended;
    expect(back.code, back.output).toBe(0);
    await says(app, "SECRET-v1-TOKEN");
    expect(p.log()).toEqual(["start v2", "stop v2", "start v1"]);
  });

  test.for([
    { mode: "dies", why: "it ended before it answered" },
    { mode: "hangs", why: "it did not answer within 8 seconds" },
    { mode: "dies later", why: "it ended by itself (3)" },
  ] as const)("goes back by itself from a new version that $mode", async ({ mode, why }, t) => {
    const { expect } = t;
    const p = project(t);
    const one = p.addVersion(1);
    await p.makeCurrent(one, null);
    const app = p.stable(mode === "hangs" ? { startMs: 8000 } : {});
    await until(() => state(p).confirmed, app);
    const two = p.addVersion(2, { mode, migrations: 2 });
    writeFileSync(join(p.data, "busy"), "");
    await p.makeCurrent(two, one);
    await says(app, "Waiting: 1 task");
    p.addNote("after the release's own backup"); // must not get lost
    rmSync(join(p.data, "busy"));
    await says(app, "WENT BACK: release 2 did not work, release 1 is the stable version again.");
    expect(app.output()).toContain(why);
    await until(() => p.log().filter((line) => line === "start v1").length === 2, app);
    expect(state(p)).toMatchObject({ current: one, previous: null, leftBehind: [two], database: null });
    expect(p.notes()).toContain("after the release's own backup");
    // A version that died before it touched the database leaves nothing to put back.
    expect(p.asides()).toHaveLength(mode === "dies" ? 0 : 1);
    if (mode !== "dies") {
      expect(app.output()).toContain("ATTENTION, the database");
      expect(p.notes(join(p.data, p.asides()[0]!))).toContain("started v2");
    }
  });

  test("does not go back for a wrong setting, or once the version has worked", async (t) => {
    const { expect } = t;
    const p = project(t);
    const [one, two, three] = [p.addVersion(1), p.addVersion(2, { mode: "setting" }), p.addVersion(3)];
    await p.makeCurrent(two, one);
    expect((await p.stable().ended).code).toBe(1);
    expect(state(p).current).toBe(two);

    await p.makeCurrent(three, one);
    const held = takeDataLock(p.data)!; // another copy of the app
    const second = await p.stable().ended;
    held.release();
    expect(second.output).toContain("already using this data folder");
    expect(state(p).current).toBe(three);

    const app = p.stable();
    await until(() => state(p).confirmed, app);
    process.kill(p.pidOf("v3"), "SIGKILL");
    const { code, output } = await app.ended;
    expect(output).toContain("To go back to the previous version: npm run rollback");
    expect(code).toBe(1);
    expect(state(p).current).toBe(three);
  });

  test("an app without its starter stops too", async (t) => {
    const p = project(t);
    await p.makeCurrent(p.addVersion(1), null);
    const app = p.stable();
    await says(app, "SECRET-v1-TOKEN");
    app.kill("SIGKILL");
    await until(() => p.stoppedByItself("v1"), app);
  });

  test("a missing or damaged switch file: refuses to start, never stops a running app", async (t) => {
    const { expect } = t;
    const p = project(t);
    expect((await p.stable().ended).output).toContain("There is no stable version yet");
    const one = p.addVersion(1);
    expect((await p.stable().ended).output).toMatch(/There is no switch file .*npm run rollback/);
    await p.makeCurrent(one, null);
    const app = p.stable();
    await says(app, "SECRET-v1-TOKEN");
    writeFileSync(p.paths.switchFile, "{");
    await says(app, "The switch file cannot be read (it is not valid JSON); the app keeps running.");
    expect(p.log()).toEqual(["start v1"]);
    const outside = {
      ...JSON.parse("{}"),
      format: 1,
      kind: "release",
      current: "../../evil",
      previous: null,
    };
    writeFileSync(p.paths.switchFile, JSON.stringify(outside));
    expect((await p.stable().ended).output).toContain("The switch file is damaged: current is wrong");
  });

  test.for([true, false])(
    "refuses a version that does not know the database (it worked before: %s)",
    async (confirmed, t) => {
      const { expect } = t;
      const p = project(t);
      const [one, two] = [p.addVersion(1), p.addVersion(2)];
      p.makeDatabase(1);
      await p.makeCurrent(two, one, { confirmed });
      // Then newer code is used by hand on the same data (npm run app).
      p.makeDatabase(2, ["a week of work"]);
      const before = state(p);
      const { output, code } = await p.stable().ended;
      expect(output).toMatch(
        /changed by a newer version\n.*002_step\.sql.*\n.*npm run release\n.*npm run rollback/,
      );
      expect(code).toBe(1);
      expect(p.log()).toEqual([]);
      expect(state(p)).toEqual(before);
      expect(p.notes()).toEqual(["a week of work"]);
    },
  );

  test("a newer database in another data folder: names the right folder, not a rollback", async (t) => {
    const { expect } = t;
    const p = project(t);
    const other = join(p.dir, "other-data");
    p.makeDatabase(2);
    await p.makeCurrent(p.addVersion(1), null, { confirmed: true, dataDir: other });
    const { code, output } = await p.stable().ended;
    expect(output).toContain(`last used another data folder: ${other}`);
    expect(output).not.toContain("rollback");
    expect(code).toBe(1);
  });

  test("never puts an older backup in place without a question", async (t) => {
    const { expect } = t;
    const p = project(t);
    const [one, two] = [p.addVersion(1), p.addVersion(2, { migrations: 2, mode: "dies later" })];
    p.makeDatabase(1);
    await p.makeCurrent(two, one);
    // The same new code was already used by hand, so the backup of the release is older than this.
    p.makeDatabase(2, ["days of work"]);
    const { output, code } = await p.stable().ended;
    expect(output).toMatch(/Not possible: .*needs your OK. Run: npm run rollback/);
    expect(code).not.toBe(0);
    expect(state(p)).toMatchObject({ current: two, database: null });
    expect(p.notes()).toContain("days of work");
    expect(p.asides()).toEqual([]);
  });

  test("the real app: start line, change to a new release, Ctrl+C", async (t) => {
    const { expect } = t;
    const p = project(t);
    const repo = join(import.meta.dirname, "..", "..", "..");
    const migrations = readdirSync(join(repo, "packages/core/src/storage/migrations")).sort();
    const real = (number: number) => {
      makeReleaseDirs(p.paths);
      const name = `${number}-abcdef`;
      const dir = versionDir(p.paths, name);
      const tested = (path: string) => !/\.test\.ts$/.test(path);
      for (const part of ["packages/core/src", "packages/server/src"]) {
        cpSync(join(repo, part), join(dir, part), { recursive: true, filter: tested });
      }
      mkdirSync(join(dir, "packages/server/scripts"));
      for (const file of TOOL_FILES) {
        cpSync(join(import.meta.dirname, file), join(dir, "packages/server/scripts", file));
      }
      const packages = join(dir, "node_modules");
      symlinkSync(join(repo, "node_modules"), packages, "junction");
      p.links.push(packages);
      finishVersion(p.paths, name, { commit: "a".repeat(40), migrations });
      return name;
    };
    const one = real(1);
    await p.makeCurrent(one, null);
    const probe = createServer();
    await new Promise<void>((done) => probe.listen(0, "127.0.0.1", done));
    const { port } = probe.address() as AddressInfo;
    await new Promise((done) => probe.close(done));
    // All agents off: the real claude is not even asked for its version.
    const env = { ACR_PORT: String(port), ACR_PROJECT_DIR: p.dir, ACR_AGENTS_OFF: "claude" };
    const app = p.stable({ startMs: 30_000 }, env);
    const token = /#token=(\S+)\s/;
    await until(() => token.test(app.output()), app, 30_000);
    const secret = token.exec(app.output())![1]!;
    const answer = await fetch(`http://127.0.0.1:${port}/api/plans`, {
      headers: { authorization: `Bearer ${secret}` },
    });
    expect(answer.status).toBe(200);
    await answer.text();
    await until(() => state(p).confirmed, app);
    expect(filesWith(p.root, secret)).toEqual([]);

    await p.makeCurrent(real(2), one);
    await until(() => app.output().split("/#token=").length === 3, app, 30_000);
    expect(app.output()).toContain("Starting release 2");
    await until(() => state(p).confirmed, app, 30_000);
    if (process.platform === "win32") app.interrupt();
    else {
      // The app itself hears first that the window was closed, as in a real terminal.
      const pid = readdirSync("/proc").find((id) => {
        try {
          return readFileSync(`/proc/${id}/cmdline`, "utf8").includes(
            join(versionDir(p.paths, state(p).current), "packages"),
          );
        } catch {
          return false;
        }
      });
      process.kill(Number(pid), "SIGHUP");
      await until(() => app.output().includes("it ended by itself (0)"), app);
    }
    await app.ended;
    const lock = lockDataDir(p.data);
    expect(lock).not.toBeNull();
    lock!.release();
    expect(existsSync(backupFile(p.data, one))).toBe(true);
  });
});
