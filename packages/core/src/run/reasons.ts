// Every reason that can block a step, a plan or its final check, sorted into: the app repairs it, or the
// user decides. The first row that matches counts. A reason that is in no row is the user's: that is the
// safe side. The same table is in SPEC.md section 4c.
//
// "rebuild": the step is built again, in a new folder, told what went wrong. "recheck": the same work is
// checked again, because no builder can change the cause. "user": `need` says what the user has to do, and
// `newTry` if building it again could help at all.
export type Rule = {
  cause: string;
  match: RegExp;
  how: "rebuild" | "recheck" | "user";
  need: string;
  newTry: boolean;
};

const rule = (cause: string, how: Rule["how"], match: RegExp, need: string, newTry = true): Rule => ({
  ...{ cause, how, match, need, newTry },
});

export const RULES: Rule[] = [
  // Always the user's, so these come first.
  rule("secret", "user", /key or password/i, "Look at what was found and say if it is secret.", false),
  rule(
    "stopped",
    "user",
    /the user (stopped|cancelled)/i,
    "You stopped this step. Press Try again if you want it.",
  ),
  rule(
    "limits",
    "user",
    /tools it must not have|MCP servers|prove its limits|limits are not proven|report its (tools|work)/i,
    "The agent did not keep to its limits. Press Try again only if you trust it.",
  ),
  rule(
    "running",
    "user",
    /may still be (running|working)/i,
    "Something from the last try may still be running. Restart your computer, then press Try again.",
  ),
  rule(
    "sign-in",
    "user",
    /not signed in|sign in again/i,
    "Sign in to the agent again, then press Try again.",
  ),
  rule(
    "agent-off",
    "user",
    /the agent \S+ cannot be used|switched off/i,
    "Switch the agent on, or give the step to another one.",
  ),
  rule("package", "user", /package\.json/i, "Fix package.json in your project, then press Try again.", false),
  rule(
    "git-setup",
    "user",
    /needs git \d|branch called "plan"|replaced by a link|did not make|checked out somewhere|was (changed|removed) by something else; put it back/i,
    "Something in your project's git needs you first; then press Try again.",
    false,
  ),
  rule("filtered", "user", /filter program/i, "Those files have to be changed by hand.", false),
  rule("closed-often", "user", /the app was closed \d+ times/i, "Press Go on."),
  rule("cut-off", "user", /the server restarted|app was closed/i, "The files are kept. Press Try again."),
  // The app's to repair.
  rule(
    "agent-failed",
    "rebuild",
    /the builder (did not finish cleanly|reported an error|gave no final answer|ran out of time)|output was lost/i,
    "The agent did not get through. Press Try again, or give the step to another agent.",
  ),
  rule(
    "no-changes",
    "rebuild",
    /made no changes|changed nothing|holds no changes/i,
    "The agent changed nothing. Say what you expect with Fix it.",
  ),
  rule(
    "wrong-files",
    "rebuild",
    /outside its allowed files|made a link/i,
    "The agent kept changing what it may not. Say what you want with Fix it.",
  ),
  rule(
    "only-asks",
    "rebuild",
    /still only asks/i,
    "The agent needs an answer from you. Write it with Fix it.",
  ),
  rule(
    "conflict",
    "rebuild",
    /cannot be added to what the plan collected/i,
    "It clashes with work done before it. Press Try again.",
  ),
  rule(
    "bad-folder",
    "rebuild",
    /git repository inside the worktree|branch was changed by something else|\.git file|cannot go on in (that|the task's) folder|log does not say/i,
    "Its folder is in a bad state. Press Try again for a new one.",
  ),
  rule(
    "reviewer",
    "recheck",
    /reviewer gave no usable answer|changed the reviewer's copy/i,
    "The reviewer gave no answer. Press Check again.",
    false,
  ),
  rule(
    "checks-run",
    "recheck",
    /checks (ran out of time|could not run to their end)|packages could not be installed/i,
    "The project's checks could not run. Look at your internet and your project, then press Check again.",
    false,
  ),
  // Failed rounds are handed to a stronger agent (hand-over.ts); after that the user decides.
  rule(
    "fix-rounds",
    "user",
    /also after \d+ fix rounds/i,
    "It still does not pass. Say what to do with Fix it, or give it to another agent.",
  ),
  rule(
    "gate",
    "user",
    /gate refused|gate error/i,
    "The checks refused to run. Look at the reason, then press Try again.",
  ),
];

export const UNKNOWN: Rule = rule("other", "user", /./, "Look at the reason and decide what to do.");

export const ruleFor = (reason: string): Rule => RULES.find(({ match }) => match.test(reason)) ?? UNKNOWN;
