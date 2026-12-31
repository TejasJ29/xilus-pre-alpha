// The name of a step or a plan: the first line of its goal, cut when that is long. No imports here, so the
// web page can use this file too: a step has the same name everywhere.
export function shortTitle(goal: string): string {
  const line = goal.trim().split("\n")[0] ?? "";
  return line.length > 60 ? `${line.slice(0, 58).trimEnd()}…` : line;
}
