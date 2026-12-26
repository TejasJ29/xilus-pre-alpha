/* eslint-disable security/detect-non-literal-fs-filename -- temporary folders made by these tests */
// Runs the copy in .release/ of throwaway projects, as the user would with a damaged project.
import {
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { builtinModules } from "node:module";
import { describe, expect as expectNow, test, vi, type TestContext } from "vitest";
import { backupFile, hasDatabase, takeDataLock } from "./stable-database.mjs";
import { readSwitch, TOOL_FILES, versionDir } from "./stable-files.mjs";
import { Project, wasKilled, type Program } from "./test-helpers.ts";

vi.setConfig({ testTimeout: 240_000 });

function project({ onTestFinished }: TestContext): Project {
  const p = new Project();
  onTestFinished(() => p.remove());
  return p;
}

const state = (p: Project) => readSwitch(p.paths).state!;
const back = (p: Project) => p.rollback("--yes").ended;

async function until(what: () => boolean, program: Program): Promise<void> {
  const end = Date.now() + 20_000;
  while (!what()) {
    if (Date.now() > end) throw new Error(`did not happen in time. Output so far:\n${program.output()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// Release 2 is current and changed the database after its backup.
async function changedDatabase(p: Project): Promise<[string, string]> {
  const names: [string, string] = [p.addVersion(1), p.addVersion(2, { migrations: 2 })];
  p.makeDatabase(1, ["old"]);
  await p.makeCurrent(names[1], names[0], { confirmed: true });
  p.makeDatabase(2, ["new"]);
  return names;
}

test("the scripts import nothing but Node's own modules and each other", () => {
  for (const file of TOOL_FILES) {
    const text = readFileSync(join(import.meta.dirname, file), "utf8");
    const imports = [...text.matchAll(/^(?:import|\} from) .*?"([^"]+)";$/gm)].map((match) => match[1]!);
    expectNow(imports.length).toBeGreaterThan(0);
    for (const name of imports) {
      const own = name.startsWith("./") && TOOL_FILES.includes(name.slice(2));
      const known = builtinModules.includes(name.replace("node:", "")) || name === "node:sqlite";
      expectNow(own || (name.startsWith("node:") && known), `${file}: ${name}`).toBe(true);
    }
  }
});

describe.concurrent("npm run rollback", () => {
  test("asks first; the database stays when the old version knows it", async (t) => {
    const { expect } = t;
    const p = project(t);
    const [one, two] = [p.addVersion(1), p.addVersion(2)];
    p.makeDatabase(1, ["mine"]);
    await p.makeCurrent(two, one, { confirmed: true });
    for (const answer of ["no\n", "\n", ""]) {
      const asked = p.rollback();
      asked.type(answer);
      const { code, output } = await asked.ended;
      expect(output).toMatch(/Goes back to: {2}release 1 [^]*Type yes to go on[^]*Nothing was changed/);
      expect(code).toBe(1);
    }
    expect(state(p).current).toBe(two);
    const asked = p.rollback();
    asked.type("yes\n");
    const { code, output } = await asked.ended;
    expect(code, output).toBe(0);
    expect(output).toContain("stays as it is; that version knows everything in it");
    expect(state(p)).toMatchObject({ kind: "rollback", current: one, previous: null, database: null });
    expect(p.notes()).toEqual(["mine"]);
    expect(p.asides()).toEqual([]);
  });

  test("a database the old version does not know: says so, keeps it aside, uses the backup", async (t) => {
    const { expect } = t;
    const p = project(t);
    const [one] = await changedDatabase(p);
    const { code, output } = await back(p);
    expect(code, output).toBe(0);
    expect(output).toMatch(/ATTENTION, the database: a newer version changed it \(002_step\.sql\)/);
    expect(output).toMatch(/will NOT be visible: plans, tasks, chats, log[^]*It is not deleted/);
    expect(state(p)).toMatchObject({ current: one, database: null });
    expect(p.notes()).toEqual(["old"]);
    expect(p.asides()).toHaveLength(1);
    expect(p.notes(join(p.data, p.asides()[0]!))).toEqual(["old", "new"]);
  });

  test("with the app running: the database only changes once the app has stopped", async (t) => {
    const { expect } = t;
    const p = project(t);
    await changedDatabase(p);
    const app = p.stable();
    await until(() => app.output().includes("SECRET-v2-TOKEN"), app);
    const { code, output } = await back(p);
    expect(code, output).toBe(0);
    await until(() => app.output().includes("SECRET-v1-TOKEN"), app);
    expect(p.log()).toEqual(["start v2", "stop v2", "start v1"]);
    expect(p.notes()).toEqual(["old", "started v1"]);
    expect(p.notes(join(p.data, p.asides()[0]!))).toEqual(["old", "new", "started v2"]);
  });

  test("refuses while a copy that was started by hand uses the data folder", async (t) => {
    const { expect } = t;
    const p = project(t);
    const [, two] = await changedDatabase(p);
    const held = takeDataLock(p.data)!;
    const { code, output } = await back(p);
    held.release();
    expect(output).toContain("was not started with npm run stable");
    expect(code).toBe(1);
    expect(state(p).current).toBe(two);
    expect(p.notes()).toEqual(["old", "new"]);
  });

  test("a second press goes further back, never to a version that was left", async (t) => {
    const { expect } = t;
    const p = project(t);
    const [one, two, three] = [p.addVersion(1), p.addVersion(2), p.addVersion(3)];
    await p.makeCurrent(three, two, { confirmed: true });
    const first = await back(p);
    expect(first.output).toContain("Release 3 will not be chosen again: another rollback goes further back.");
    expect(state(p)).toMatchObject({ current: two, previous: one, leftBehind: [three], last: 3 });
    await back(p);
    expect(state(p)).toMatchObject({ current: one, previous: null, leftBehind: [three, two] });
    const { code, output } = await back(p);
    expect(output).toContain("there is no older stable version to go back to");
    expect(code).toBe(1);
    expect(state(p).current).toBe(one);
  });

  test("works when everything but .release and the data is gone", async (t) => {
    const { expect } = t;
    const p = project(t);
    p.writeApp(p.root, { label: "checkout" });
    const [one] = await changedDatabase(p);
    for (const entry of readdirSync(p.root)) {
      if (entry !== ".release" && entry !== "data") rmSync(join(p.root, entry), { recursive: true });
    }
    expect((await back(p)).code).toBe(0);
    expect(state(p).current).toBe(one);
    const app = p.run([join(p.paths.release, "stable.mjs")]);
    await until(() => app.output().includes("SECRET-v1-TOKEN"), app);
    app.kill("SIGKILL"); // the app notices and stops by itself
    await until(() => p.stoppedByItself("v1"), app);
  });

  test("leaves out versions that are not whole", async (t) => {
    const { expect } = t;
    const p = project(t);
    const names = [1, 2, 3, 4, 5].map((n) => p.addVersion(n));
    await p.makeCurrent(names[4]!, names[3]!, { confirmed: true });
    const file = (n: number) => join(versionDir(p.paths, names.at(n)!), "packages/server/src/main.ts");
    rmSync(file(3)); // missing
    writeFileSync(file(2), "// changed"); // changed
    const moved = join(p.dir, "moved"); // a folder that is a link now
    renameSync(join(versionDir(p.paths, names[1]!), "packages"), moved);
    symlinkSync(moved, join(versionDir(p.paths, names[1]!), "packages"), "junction");
    const { output } = await back(p);
    expect(output).toMatch(/release 4 is left out: packages\/server\/src\/main.ts is missing/);
    expect(output).toMatch(/release 3 is left out: packages\/server\/src\/main.ts was changed/);
    expect(output).toMatch(/release 2 is left out: .* is missing \(and \d+ more\)/);
    expect(state(p).current).toBe(names[0]);
  });

  test("killed at any moment: the next rollback finishes it, a start never swaps the database", async (t) => {
    const { expect } = t;
    for (const step of ["switched", "kept aside", "replaced"]) {
      for (const by of ["rollback", "start"]) {
        const p = project(t);
        const [one] = await changedDatabase(p);
        expect(wasKilled(await p.rollbackDyingAt(step).ended)).toBe(true);
        expect(hasDatabase(p.data)).toBe(true);
        if (by === "rollback") {
          const { output } = await back(p);
          expect(output).toContain("An earlier rollback to release 1 was cut off. This finishes it.");
          expect(output.includes("ATTENTION, the database")).toBe(step !== "replaced");
          expect(p.notes()).toEqual(["old"]);
        } else if (step !== "replaced") {
          p.addNote("days of work since");
          const { code, output } = await p.stable().ended;
          expect(output).toMatch(/A rollback was cut off .*Nothing was changed now.*npm run rollback/);
          expect(code).toBe(1);
          expect(p.notes()).toEqual(["old", "new", "days of work since"]);
          expect((await back(p)).code).toBe(0);
          expect(p.notes()).toEqual(["old"]);
          const kept = p.asides().map((file) => p.notes(join(p.data, file)));
          expect(kept).toContainEqual(["old", "new", "days of work since"]);
          continue;
        } else {
          const app = p.stable();
          await until(() => app.output().includes("SECRET-v1-TOKEN"), app);
          expect(p.notes()).toEqual(["old", "started v1"]);
          app.interrupt();
          await app.ended;
        }
        expect(state(p), step).toMatchObject({ current: one, database: null });
        expect(p.asides(), step).toHaveLength(1);
        expect(p.notes(join(p.data, p.asides()[0]!))).toEqual(["old", "new"]);
      }
    }
  });

  test("cut off, and the backup is gone: says what helps, and nothing is lost", async (t) => {
    const { expect } = t;
    const p = project(t);
    const [one, two] = await changedDatabase(p);
    await p.rollbackDyingAt("switched").ended;
    rmSync(backupFile(p.data, two));
    const { code, output } = await back(p);
    expect(output).toMatch(/no backup from before it. Nothing was changed. .*npm run release/);
    expect(code).toBe(1);
    expect(state(p).current).toBe(one);
    expect(p.notes()).toEqual(["old", "new"]);
  });

  test("a missing or damaged switch file: the newest whole version is put in place", async (t) => {
    const { expect } = t;
    const p = project(t);
    const [one, two] = [p.addVersion(1), p.addVersion(2)];
    await p.makeCurrent(two, one);
    writeFileSync(p.paths.switchFile, "{");
    const { output } = await back(p);
    expect(output).toContain("The switch file is missing or damaged");
    expect(state(p)).toMatchObject({ current: two, previous: one, last: 2 });
    expect(readdirSync(p.paths.release).some((name) => name.includes(".broken-"))).toBe(true);
    rmSync(p.paths.switchFile);
    await back(p);
    expect(state(p).current).toBe(two);
    await back(p);
    expect(state(p).current).toBe(one);
  });

  test("a current version that a newer database stops: only the database is put right", async (t) => {
    const { expect } = t;
    const p = project(t);
    const [one, two] = [p.addVersion(1), p.addVersion(2)];
    p.makeDatabase(1, ["old"]);
    await p.makeCurrent(two, one, { confirmed: true });
    p.makeDatabase(2, ["new"]); // for example by npm run app on newer code
    const { output } = await back(p);
    expect(output).toContain("The version stays the same this time");
    expect(state(p)).toMatchObject({ current: two, previous: one, database: null });
    expect(p.notes()).toEqual(["old"]);
  });

  test("without a fitting backup nothing is changed", async (t) => {
    const { expect } = t;
    const p = project(t);
    const [, two] = await changedDatabase(p);
    rmSync(backupFile(p.data, two));
    const { code, output } = await back(p);
    expect(output).toContain("there is no backup from before it. Nothing was changed.");
    expect(code).toBe(1);
    expect(state(p).current).toBe(two);
  });

  test("links in .release/ are refused", async (t) => {
    const { expect } = t;
    const p = project(t);
    const [one, two] = [p.addVersion(1), p.addVersion(2)];
    await p.makeCurrent(two, one);
    const real = join(p.dir, "elsewhere");
    renameSync(p.paths.versions, real);
    symlinkSync(real, p.paths.versions, "junction");
    const { code, output } = await back(p);
    expect(output).toContain("must be a normal folder, not a link");
    expect(code).toBe(1);
    // One version that is a link does not count as one.
    unlinkSync(p.paths.versions);
    renameSync(real, p.paths.versions);
    renameSync(versionDir(p.paths, one), join(p.dir, "one"));
    symlinkSync(join(p.dir, "one"), versionDir(p.paths, one), "junction");
    expect((await back(p)).output).toContain("there is no older stable version");
    expect(state(p).current).toBe(two);
  });

  test("uses the data folder the stable version last ran with", async (t) => {
    const { expect } = t;
    const p = project(t);
    const [one, two] = [p.addVersion(1), p.addVersion(2)];
    await p.makeCurrent(two, one);
    const other = join(p.dir, "other-data");
    const app = p.stable({}, { ACR_DATA_DIR: other });
    await until(() => state(p).confirmed, app);
    app.interrupt();
    await app.ended;
    expect(state(p).dataDir).toBe(other);
    await back(p);
    expect(state(p)).toMatchObject({ current: one, dataDir: other });
  });
});
