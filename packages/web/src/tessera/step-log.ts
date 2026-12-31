// The words for what the agent of a step did (GET /api/tasks/:id/log). Rules only: drawn by step-log-view.js.
export type StepLine = { id: number; at: string; kind: string; file?: string; text?: string };
export type StepLog = { lines: StepLine[]; before: number | null };

// `says`: the agent's own words, in full. `quiet`: work with its tools. `mark`: what became of the work.
export type LogRow = {
  key: string;
  at: string;
  look: "says" | "quiet" | "mark";
  icon: string | null;
  sign: string | null;
  text: string;
  names: string[]; // files and words it searched for, each one once
};

const TOOLS = new Map([
  ["reads", { icon: "eye", text: "Read", nothing: "a file" }],
  ["writes", { icon: "pencil", text: "Changed", nothing: "a file" }],
  ["searches", { icon: "search", text: "Searched for", nothing: "something" }],
  ["looks", { icon: "folder", text: "Looked for files", nothing: "" }],
  ["other", { icon: "wrench", text: "Used", nothing: "a tool" }],
  ["failed", { icon: "alert-triangle", text: "That did not work", nothing: "" }],
]);

// With the sign that a step has in the same moment (tiles.js).
const MARKS = new Map([
  ["started", { sign: null, text: "Began" }],
  ["submitted", { sign: null, text: "Handed in its work" }],
  ["checks-passed", { sign: "done", text: "The checks passed" }],
  ["checks-refused", { sign: "blocked", text: "The checks refused it" }],
  ["checks-unfinished", { sign: "blocked", text: "The checks did not run to their end" }],
  ["review-passed", { sign: "done", text: "The reviewer passed it" }],
  ["review-refused", { sign: "blocked", text: "The reviewer refused it" }],
  ["review-unclear", { sign: "blocked", text: "The reviewer gave no clear answer" }],
]);

const nameOf = ({ file, text }: StepLine) => file ?? text ?? null;

function rowOf(line: StepLine): LogRow | null {
  const about = { key: String(line.id), at: line.at, icon: null, sign: null };
  if (line.kind === "says") return { ...about, look: "says", text: line.text ?? "", names: [] };
  const mark = MARKS.get(line.kind);
  if (mark !== undefined) return { ...about, look: "mark", ...mark, names: [] };
  const tool = TOOLS.get(line.kind);
  if (tool === undefined) return null; // a newer server knows more than this page
  const name = nameOf(line);
  const text = name === null ? `${tool.text} ${tool.nothing}`.trim() : tool.text;
  return { ...about, look: "quiet", icon: tool.icon, text, names: name === null ? [] : [name] };
}

// The same kind of work several times in a row is one row: "Read a.js, b.js, c.js".
export function rowsOf(lines: StepLine[]): LogRow[] {
  const rows: LogRow[] = [];
  for (const line of lines) {
    const row = rowOf(line);
    if (row === null) continue;
    const last = rows.at(-1);
    if (row.look === "quiet" && last?.look === "quiet" && last.text === row.text && last.icon === row.icon) {
      last.names = [...new Set([...last.names, ...row.names])];
      last.at = row.at;
    } else rows.push(row);
  }
  return rows;
}

// News are asked for from the newest on. What was loaded before that stays, if the two still meet.
export function withLatest(log: StepLog | null, latest: StepLog): StepLog {
  const first = latest.lines[0]?.id;
  if (log === null || first === undefined || latest.before === null) return latest;
  const older = log.lines.filter(({ id }) => id < first);
  const isGap = older.length === log.lines.length; // more came in than one answer holds
  return isGap ? latest : { lines: [...older, ...latest.lines], before: log.before };
}

export const withOlder = (log: StepLog, older: StepLog): StepLog => ({
  lines: [...older.lines, ...log.lines],
  before: older.before,
});
