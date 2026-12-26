/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by these tests */
// What agents write to each other through the app, in whole runs with the fake program: whose notes reach
// a later step, what a stand-in is told, and an agent that only asks.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it } from "vitest";
import { planMessages } from "../storage/messages.ts";
import { insertTask, latestBlockedReason } from "../storage/tasks.ts";
import { shownMessages } from "../team/team-view.ts";
import { World, type ReviewAction } from "./plan-test-helpers.ts";

const DECIDES = "You decide, in place of the user";
const ANSWERS = "A teammate stopped in the middle";
const LONG = { timeout: 90_000 }; // several whole rounds of agents and checks run in one test

let world: World;
beforeEach(() => {
  world = new World();
});
afterEach(() => world.close());

const prompts = (name: string): string[] =>
  existsSync(world.at(name))
    ? readFileSync(world.at(name), "utf8")
        .trim()
        .split("\n")
        .map((line) => (JSON.parse(line) as { prompt: string }).prompt)
    : [];
const builds = (goal: string, more: ReviewAction = {}): ReviewAction => ({
  match: ["You are a builder", `test ${goal}`],
  write: { [`src/${goal}.txt`]: `${goal}\n` },
  log: world.at(goal),
  ...more,
});
// One run after the other, each with an answer of its own.
const inTurn = (goal: string, runs: ReviewAction[]) =>
  runs.map((run, i) => builds(goal, { once: world.at(`${goal}-${i}`), ...run }));
const after = (planId: string, goal: string, dependencies: string[]) =>
  insertTask(
    world.db,
    {
      ...{ goal, allowedFiles: [`src/${goal}.txt`], acceptanceTest: `test ${goal}` },
      ...{ assignedAgent: "claude-haiku", dependencies },
    },
    null,
    { planId },
  ).id;
const reaches = (id: string, wanted: string) => expect.poll(() => world.status(id), LONG).toBe(wanted);
const APPROVES = { match: DECIDES, answer: "APPROVE" };
const broken = (text: string) => ({ write: { "src/alpha.txt": `broken ${text}\n` } });

it("hands on only the notes of the round whose work was collected", async () => {
  const planId = world.plan();
  const alpha = world.task(planId, "alpha");
  const beta = after(planId, "beta", [alpha]);
  const says = (n: number) => `Done.\nNOTE TO TEAM: The format is text.\nNOTE TO TEAM: Call it name${n}.`;
  const runner = world.runner({
    builderActions: [
      ...inTurn("alpha", [
        { ...broken("1"), answer: says(1) },
        { ...broken("2"), answer: says(2) },
        { answer: says(3) },
      ]),
      builds("beta"),
    ],
    lead: [APPROVES],
  });
  runner.start(planId);
  await reaches(beta, "done");
  // An agent that corrects its work begins anew, so it must hear what it had told the others.
  expect(prompts("alpha")[1]).toMatch(/no longer count[^]*Call it name1\./);
  expect(prompts("alpha")[2]).toContain("Call it name2.");
  expect(prompts("alpha")[2]).not.toContain("Call it name1.");
  const [prompt] = prompts("beta");
  expect(prompt?.match(/name\d/g)).toEqual(["name3"]);
  expect(prompt).toContain("The format is text."); // said in every round, and still true
}, 100_000);

it("a stand-in hears that work which was refused has not passed its checks", async () => {
  const planId = world.plan();
  const alpha = world.task(planId, "alpha");
  const beta = world.task(planId, "beta");
  const asks = { waitFor: world.at("go"), answer: "QUESTION TO STEP 1: may I use `src/**/*.ts` and `2**3`?" };
  const runner = world.runner({
    reviewer: [{ match: ["You are the reviewer", "test alpha"], exit: 1 }],
    builderActions: [builds("alpha"), ...inTurn("beta", [asks, {}])],
    lead: [{ match: ANSWERS, answer: "yes", log: world.at("answers") }, APPROVES],
  });
  runner.start(planId);
  await reaches(alpha, "blocked");
  writeFileSync(world.at("go"), "");
  await reaches(beta, "done");
  const [prompt] = prompts("answers");
  expect(prompt).toContain("has not passed its checks");
  expect(prompt).not.toContain("You did the task below");
  expect(planMessages(world.db, planId)[0]?.text).toBe("may I use `src/**/*.ts` and `2**3`?");
}, 100_000);

it("a stand-in hears that work whose checks still run has not passed them", async () => {
  const planId = world.plan();
  const alpha = world.task(planId, "alpha");
  const beta = world.task(planId, "beta");
  const runner = world.runner({
    reviewer: [{ match: ["You are the reviewer", "test alpha"], waitFor: world.at("reviewed") }],
    builderActions: [
      builds("alpha"),
      ...inTurn("beta", [{ waitFor: world.at("go"), answer: "QUESTION TO STEP 1: which name?" }, {}]),
    ],
    lead: [{ match: ANSWERS, answer: "alpha", log: world.at("answers") }, APPROVES],
  });
  runner.start(planId);
  const state = (id: string) => runner.reviewState({ id, status: world.status(id)! });
  await expect.poll(() => state(alpha), LONG).toBe("reviewing");
  writeFileSync(world.at("go"), "");
  await expect.poll(() => prompts("answers").length, LONG).toBe(1);
  expect(state(alpha)).toBe("reviewing");
  expect(prompts("answers")[0]).toContain("has not passed its checks");
  writeFileSync(world.at("reviewed"), "");
  await reaches(beta, "done");
}, 100_000);

const asksFor = (what: string) => ({ answer: `QUESTION TO LEAD: ${what}?` });

it("an agent that asks a fourth time is told to decide itself, and can still finish", async () => {
  const planId = world.plan();
  const id = world.task(planId, "alpha");
  const runner = world.runner({
    builderActions: inTurn("alpha", [asksFor("one"), asksFor("two"), asksFor("three"), asksFor("four"), {}]),
    lead: [{ match: ANSWERS, answer: "Blue.", log: world.at("answers") }, APPROVES],
  });
  runner.start(planId);
  await reaches(id, "done");
  expect(prompts("answers")).toHaveLength(3);
  const replies = shownMessages(world.db, planId).flatMap(({ reply }) => reply ?? []);
  expect(replies).toEqual(["given", "given", "given", "none"]);
  expect(prompts("alpha")).toHaveLength(5);
  expect(prompts("alpha")[4]).toMatch(/four\?[^]*Nobody was asked/);
}, 100_000);

it("an agent that only asks ends as not finished, and Try again works", async () => {
  const planId = world.plan();
  const id = world.task(planId, "alpha");
  const only = ["one", "two", "three", "four", "five"].map(asksFor);
  const runner = world.runner({
    builderActions: [...inTurn("alpha", only), builds("alpha")],
    lead: [{ match: ANSWERS, answer: "Blue." }, APPROVES],
  });
  runner.start(planId);
  await reaches(id, "blocked");
  await expect.poll(runner.running, LONG).toEqual([]);
  expect(prompts("alpha")).toHaveLength(5);
  expect(latestBlockedReason(world.db, id)).toMatch(/did not finish.*3 questions.*five\?/);
  expect(runner.fix(id, "Take blue.")).toMatchObject({ ok: true });
  await reaches(id, "done");
  const last = prompts("alpha")[5];
  expect(last).toContain("You have 3 questions left");
  expect(last).toContain("five?");
}, 100_000);
