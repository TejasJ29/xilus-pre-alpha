// A project chat that runs fake-claude.mjs instead of Claude, on a small git project of its own.
/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this helper */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../gate/test-helpers.ts";
import { createPlan, getPlan } from "../storage/plans.ts";
import { createLeadChatRunner, type LeadChatConfig, type PlanStart } from "./lead-chat.ts";
import { createChatFixture, initLine, resultLine, textLine } from "./test-helpers.ts";

const FAKE = join(import.meta.dirname, "..", "runner", "fixtures", "fake-claude.mjs");
export const READ_ONLY = { tools: ["Read", "Grep", "Glob"] };
export const question = { message: "Which colour?", choices: ["Blue", "Red"], proposal: null };
export const proposal = (goal = "Build a blue page") => ({
  message: "Here is what I have in mind.",
  choices: [],
  proposal: { goal, summary: ["A blue page"] },
});

export function createLeadChatFixture() {
  const base = createChatFixture();
  const { db, dir, files } = base;
  const repo = join(dir, "repo");
  const scratchDir = join(dir, "scratch");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "add", "--all");
  git(repo, "commit", "-q", "-m", "start");

  // Shared with the runner, so a test can change what the next run does.
  const prefixArgs: string[] = [];
  function says(answer: unknown, args: string[] = [], init: object = READ_ONLY): void {
    const text = typeof answer === "string" ? answer : JSON.stringify(answer);
    base.fake({ lines: [initLine({ ...init }), textLine("Looking at the files."), resultLine(text)] });
    const record = ["--record-args", files.args, "--actions", files.actions];
    prefixArgs.splice(0, Infinity, FAKE, "--fixture", files.fixture, "--delay", "0", ...record, ...args);
  }
  says(question);

  const startPlan = (goal: string, template: string): PlanStart => ({
    ok: true,
    planId: createPlan(db, { goal, projectDir: repo, model: "opus", template }).id,
  });
  const makeRunner = (change: Partial<LeadChatConfig> = {}) =>
    createLeadChatRunner(db, {
      projectDir: repo,
      scratchDir,
      startPlan,
      describePlan: (id) => ({ status: getPlan(db, id)?.status }),
      command: process.execPath,
      extras: { prefixArgs },
      ...change,
    });
  // The plain chat as after a restart: a new one on the same log.
  const justChatAgain = () => base.makeRunner();
  return { ...base, repo, scratchDir, says, startPlan, justChat: base.runner, justChatAgain, makeRunner };
}
