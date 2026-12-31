// The causes the app repairs by itself (reasons.ts), as the user reads them after "because". No imports here,
// so the web page can use this file too.
export const CAUSE_WORDS = new Map([
  ["agent-failed", "the agent did not get through"],
  ["no-changes", "the agent changed nothing"],
  ["wrong-files", "the agent changed what it may not"],
  ["only-asks", "the agent only asked"],
  ["conflict", "it clashed with work done before it"],
  ["bad-folder", "its folder was in a bad state"],
  ["reviewer", "the reviewer gave no answer"],
  ["checks-run", "the checks could not run"],
]);
