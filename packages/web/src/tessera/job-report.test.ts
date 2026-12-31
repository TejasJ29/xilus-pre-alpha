import { expect, it } from "vitest";
import { factsOf, guessText, lengthOf, stepRows, workerRows, type JobReport } from "./job-report.ts";
// @ts-expect-error: a plain JavaScript drawing file
import { reportHtml } from "./job-report-view.js";

const step: JobReport["steps"][number] = {
  ...{ id: "a", title: "Menu", status: "done", agents: ["Haiku"], tries: 1, workedMs: 240_000 },
  ...{ written: 300, refusals: [] },
};
const report: JobReport = {
  ...{ title: "A shop", end: "merged", lastCheckRefusals: 0, runsWithoutUsage: 0, limits: [] },
  ...{ startedAt: "2026-12-30T10:00:00Z", endedAt: "2026-12-30T11:05:00Z", steps: [step] },
  tokens: { read: 12_000, written: 400 },
  workers: [
    { name: "Haiku", isBuilder: true, runs: 1, steps: 1, firstTry: 1, read: 0, written: 300 },
    { name: "The reviewer", isBuilder: false, runs: 2, steps: 0, firstTry: 0, read: 0, written: 100 },
  ],
};

it("says how long, how much and what went wrong", () => {
  expect(factsOf(report)).toEqual([
    { name: "Time", text: "1 h 5 min", more: "4 min of building, all steps added up" },
    { name: "End", text: "In your project", more: null },
    { name: "Tokens", text: "400 written, 12k read", more: null },
  ]);
  const limits: JobReport["limits"] = [
    { window: "five_hour", used: 12 },
    { window: "seven_day", used: 1.5 },
  ];
  const facts = factsOf({ ...report, limits, runsWithoutUsage: 1, lastCheckRefusals: 2 });
  expect(facts.map(({ text }) => text)).toContain("5-hour limit up by 12%, Weekly limit up by 1.5%");
  expect(facts.map(({ text }) => text)).toContain("Refused the whole twice");
  expect(facts.map(({ more }) => more)).toContain("1 run did not say how much, so it was more");
  expect(factsOf({ ...report, startedAt: null })).toHaveLength(1);
});

it("says for each step who made it and who sent it back", () => {
  const aboutOf = (more: Partial<typeof step>) =>
    stepRows({ ...report, steps: [{ ...step, ...more }] })[0]!.about;
  expect(aboutOf({})).toBe("Haiku");
  expect(aboutOf({ agents: ["Haiku", "Opus"], tries: 2 })).toBe("Haiku, then Opus. Took 2 tries");
  const refusals: (typeof step)["refusals"] = [
    { by: "checks", times: 2 },
    { by: "you", times: 1 },
  ];
  expect(aboutOf({ refusals, tries: 4 })).toBe("Haiku. Sent back by the checks twice and you once");
  expect(aboutOf({ status: "blocked" })).toBe("Stuck. Haiku");
  expect(stepRows(report)[0]).toMatchObject({ time: "4 min", share: 75 });
  expect(workerRows(report).map(({ about, share }) => [about, share])).toEqual([
    ["1 finished step, 1 at the first try", 75],
    ["2 runs", 25],
  ]);
});

it("guesses only when there is something to judge by", () => {
  expect(guessText(null, 3)).toBeNull();
  const usual = { jobs: 3, workedMs: 250_000, fiveHour: 1.6 };
  expect(guessText(usual, 4)).toBe(
    "Roughly 15 min of building and 6% of your 5-hour limit, going by your last 3 jobs",
  );
  expect(guessText({ ...usual, jobs: 1, fiveHour: null }, 1)).toBe(
    "Roughly 4 min of building, going by your last job",
  );
  expect(guessText({ ...usual, fiveHour: 60 }, 2)).toContain("more than one 5-hour limit");
  expect([10_000, 3_600_000, 5_400_000].map(lengthOf)).toEqual(["under a minute", "1 h", "1 h 30 min"]);
});

it("words of an agent never become a part of the page", () => {
  const title = "<img src=x onerror=alert(1)>";
  const html: string = reportHtml({ ...report, title, steps: [{ ...step, title, agents: [title] }] });
  expect(html).not.toContain("<img");
  expect(html).toContain("&lt;img");
});
