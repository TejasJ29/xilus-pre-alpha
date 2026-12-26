// Parses and validates the lead agent's plan. The agent's text is untrusted, so nothing
// here trusts it: it must be exactly one JSON object that passes every rule below.
import { z } from "zod";
import { newAgentSchema, type NewAgent, type NewAgentRules } from "../templates/plan-team.ts";
import { clean, holdsLikelySecret } from "../runner/redact.ts";

export const MAX_TASKS = 8;
// Room for every decision about looks and behaviour: the builder sees only this, not the chat. Far more than
// the lead is asked for, because it cannot count characters well and a good plan must not fail on that.
export const MAX_TASK_GOAL = 8000;

export type PlanTask = {
  id: string;
  goal: string;
  allowed_files: string[];
  acceptance_test: string;
  dependencies: string[];
  role: string; // one of the plan's template roles that may edit
  assigned_agent: string; // an agent that was available when the plan was checked
  assignment_reason: string;
};

// `roles`: the role ids a task may have. They depend on the plan's template (templates/roles.ts).
// `agents`: the ids of the agents that are available now (agents/registry.ts).
// `newAgents`: only when the user lets the lead create agents; the plan may then hold some.
export type PlanRules = { roles: string[]; agents: string[]; newAgents?: NewAgentRules | undefined };

// Where a problem is, so that a screen can say it at the field the user has to change. The `reason` beside
// it is for the lead and the log; the words for the user are the screen's.
export type PlanProblem = {
  kind:
    | "empty"
    | "too_long"
    | "too_many"
    | "bad_path"
    | "hidden_characters"
    | "secret"
    | "twice"
    | "overlap"
    | "waits_for_itself"
    | "waits_for_missing"
    | "circle"
    | "not_available";
  tasks: readonly string[]; // the ids of the tasks it is about
  field: keyof PlanTask;
  max?: number; // for too_long and too_many
  value?: string; // for a file: the one it is about
};

// `problem` is only there when it belongs to a field of a task.
export type PlanCheck =
  | { ok: true; tasks: PlanTask[]; newAgents?: NewAgent[] }
  | { ok: false; reason: string; problem?: PlanProblem };

type Found = { reason: string; problem?: PlanProblem };

const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((s) => !s.includes("\0"), "must not contain NUL");

// The only characters a path segment may use. An allow-list, not a block-list: anything unusual
// (spaces, brackets, braces, "!", "@", "+", ":", "~", "$", control, bidi or zero-width characters,
// any non-ASCII) is refused, so no glob extension, Windows stream or short name, or look-alike
// can slip through. "*" and "?" are the only wildcards.
const SEGMENT = /^[A-Za-z0-9._*?-]+$/;

// One allowed-files entry: a relative path or glob, always with forward slashes.
// We reject (not fix) a leading "./" so every stored path has exactly one spelling.
export function pathProblem(path: string): string | null {
  if (path.includes("\\")) return "must use forward slashes only";
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) return "must be relative, not absolute";
  if (path.startsWith("./")) return 'must not start with "./"';
  const segments = path.split("/");
  // A trailing "/" (a directory) leaves one empty last segment: the only empty one allowed.
  if (segments.length > 1 && segments.at(-1) === "") segments.pop();
  for (const segment of segments) {
    if (segment === "**") continue;
    if (segment === "") return "must not contain empty segments";
    if (segment === "..") return 'must not contain ".."';
    if (segment === ".") return 'must not contain "."';
    if (!SEGMENT.test(segment)) return "may only use letters, digits, . _ - * ? and /";
    // Windows silently drops a trailing dot, so "src." would really mean "src".
    if (segment.endsWith(".")) return 'must not have a part ending in "."';
  }
  return null;
}

const MAX_FILE_CHARS = 200;
const allowedFile = z
  .string()
  .min(1)
  .max(MAX_FILE_CHARS)
  .superRefine((path, ctx) => {
    const problem = pathProblem(path);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  });

const TASK_ID = /^t[1-8]$/;

// Built per check, because the valid roles differ per plan and the agents per start of the app.
// One message each covers a missing value too.
const planSchema = ({ roles: teamRoles, agents, newAgents }: PlanRules) => {
  const roles = [...teamRoles, ...(newAgents?.ids ?? [])];
  const role = z.enum(roles, { error: `must be one of this template's roles: ${roles.join(", ")}` });
  const agent = z.enum(agents, { error: `must be an agent that is available now: ${agents.join(", ")}` });
  const taskSchema = z.strictObject({
    id: z.string().regex(TASK_ID, "id must be t1 to t8"),
    goal: text(MAX_TASK_GOAL),
    allowed_files: z.array(allowedFile).min(1).max(20),
    acceptance_test: text(500),
    dependencies: z.array(z.string().max(10)).max(MAX_TASKS),
    role,
    assigned_agent: agent,
    assignment_reason: text(300),
  });

  return z.strictObject({
    tasks: z.array(taskSchema).min(1).max(MAX_TASKS),
    ...(newAgents ? { new_agents: z.array(newAgentSchema).max(newAgents.ids.length).default([]) } : {}),
  });
};

// The only wildcards a path may contain (see SEGMENT above).
const GLOB_CHARS = /[*?]/;

// Everything before the first wildcard. For a plain path that is the whole path.
function staticPrefix(path: string): string {
  const at = path.search(GLOB_CHARS);
  return at === -1 ? path : path.slice(0, at);
}

// Conservative on purpose: when unsure, say "overlap". Case-insensitive because of Windows.
export function filesOverlap(a: string, b: string): boolean {
  const x = a.toLowerCase().replace(/\/$/, "");
  const y = b.toLowerCase().replace(/\/$/, "");
  if (x === y) return true;
  if (GLOB_CHARS.test(x) || GLOB_CHARS.test(y)) {
    const px = staticPrefix(x);
    const py = staticPrefix(y);
    return px.startsWith(py) || py.startsWith(px);
  }
  // Directory prefix: "src" contains "src/a.ts", but "src" does not contain "src2/a.ts".
  return y.startsWith(`${x}/`) || x.startsWith(`${y}/`);
}

// Within one task: the same file twice (any case, with or without a trailing "/"), or the same dependency twice.
function findDuplicate(tasks: PlanTask[]): Found | null {
  for (const task of tasks) {
    const files = task.allowed_files.map((f) => f.toLowerCase().replace(/\/$/, ""));
    const again = task.allowed_files.find((_, i) => files.indexOf(files.at(i)!) !== i);
    if (again !== undefined) {
      const problem = { kind: "twice", tasks: [task.id], field: "allowed_files", value: again } as const;
      return { reason: `task ${task.id} lists a file twice`, problem };
    }
    if (new Set(task.dependencies).size !== task.dependencies.length) {
      const problem = { kind: "twice", tasks: [task.id], field: "dependencies" } as const;
      return { reason: `task ${task.id} lists a dependency twice`, problem };
    }
  }
  return null;
}

// Says where, so that the lead's next try and the user know where to look. Never the text itself.
const secretIn = (where: string) => `the plan contained something that looks like a secret (${where})`;

// The plan is stored and shown, and later handed to other agents: it must not carry a credential.
// Not the event log's redaction: that hides whatever follows a name such as "password", and ordinary
// requirements would be refused.
function findSecret(tasks: PlanTask[]): Found | null {
  for (const task of tasks) {
    const fields: [keyof PlanTask, string][] = [
      ["goal", task.goal],
      ["acceptance_test", task.acceptance_test],
      ["assignment_reason", task.assignment_reason],
      ...task.allowed_files.map((file): [keyof PlanTask, string] => ["allowed_files", file]),
    ];
    const found = fields.find(([, value]) => holdsLikelySecret(value));
    if (found) {
      const [field] = found;
      return {
        reason: secretIn(`task ${task.id}, ${field}`),
        problem: { kind: "secret", tasks: [task.id], field },
      };
    }
  }
  return null;
}

// Every task of a new agent needs that agent, and nobody may look like someone else in the team.
function findNewAgentProblem(tasks: PlanTask[], created: NewAgent[], rules: NewAgentRules): string | null {
  const missing = rules.ids.slice(created.length);
  const lost = tasks.find((task) => missing.includes(task.role));
  if (lost) return `task ${lost.id} has the role of a new agent that is not in new_agents`;
  const names = [...rules.taken, ...created.map(({ name }) => name)].map((name) => name.toLowerCase());
  if (new Set(names).size !== names.length) return "a new agent has a name that is taken already";
  for (const [i, { name, description }] of created.entries()) {
    if (holdsLikelySecret(name)) return secretIn(`new agent ${i + 1}, name`);
    if (holdsLikelySecret(description)) return secretIn(`new agent ${i + 1}, description`);
  }
  return null;
}

function findOverlap(tasks: PlanTask[]): Found | null {
  for (const [i, first] of tasks.entries()) {
    for (const second of tasks.slice(i + 1)) {
      const clash = first.allowed_files.find((a) => second.allowed_files.some((b) => filesOverlap(a, b)));
      if (clash === undefined) continue;
      const both = [first.id, second.id];
      return {
        reason: `tasks ${both.join(" and ")} overlap on files`,
        problem: { kind: "overlap", tasks: both, field: "allowed_files", value: clash },
      };
    }
  }
  return null;
}

function findDependencyProblem(tasks: PlanTask[]): Found | null {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const field = "dependencies";
  for (const task of tasks) {
    for (const dep of task.dependencies) {
      if (dep === task.id) {
        const problem = { kind: "waits_for_itself", tasks: [task.id], field } as const;
        return { reason: `task ${task.id} depends on itself`, problem };
      }
      if (!byId.has(dep)) {
        const problem = { kind: "waits_for_missing", tasks: [task.id], field } as const;
        return { reason: `task ${task.id} depends on unknown task`, problem };
      }
    }
  }
  // Depth-first walk: reaching a task that is still on the way here means a cycle, from that task on.
  const done = new Set<string>();
  function cycleFrom(id: string, way: string[]): string[] | null {
    if (done.has(id)) return null;
    if (way.includes(id)) return way.slice(way.indexOf(id));
    for (const dep of byId.get(id)!.dependencies) {
      const cycle = cycleFrom(dep, [...way, id]);
      if (cycle !== null) return cycle;
    }
    done.add(id);
    return null;
  }
  for (const { id } of tasks) {
    const cycle = cycleFrom(id, []);
    if (cycle === null) continue;
    return { reason: "dependencies form a cycle", problem: { kind: "circle", tasks: cycle, field } };
  }
  return null;
}

// The reason is shown to the user and stored, so it is cleaned and cut short.
function fail(reason: string, problem?: PlanProblem): PlanCheck {
  const refusal = { ok: false, reason: clean(reason, 300) } as const;
  if (problem === undefined) return refusal;
  const { value } = problem;
  return {
    ...refusal,
    problem: value === undefined ? problem : { ...problem, value: clean(value, MAX_FILE_CHARS) },
  };
}

const FIELDS: ReadonlySet<unknown> = new Set<keyof PlanTask>([
  ...(["goal", "allowed_files", "acceptance_test", "dependencies"] as const),
  ...(["role", "assigned_agent", "assignment_reason"] as const),
]);

function kindOf({ code }: z.core.$ZodIssue, field: unknown): PlanProblem["kind"] | null {
  if (field === "role") return null; // no screen lets the user change it
  if (field === "assigned_agent") return "not_available";
  if (code === "too_small") return "empty";
  if (code === "custom") return field === "allowed_files" ? "bad_path" : "hidden_characters";
  return null; // a wrong type: no form can send that
}

// Undefined if it is about no field of a task that can be named.
function problemOf(issue: z.core.$ZodIssue, value: unknown): PlanProblem | undefined {
  const [list, index, field, entry] = issue.path;
  const task = (value as { tasks: Record<string, unknown>[] } | null)?.tasks?.[Number(index)];
  const id = task?.id;
  if (list !== "tasks" || typeof id !== "string" || !TASK_ID.test(id) || !FIELDS.has(field)) return undefined;
  const about = { tasks: [id], field: field as keyof PlanTask };
  const isEntry = field === "allowed_files" && entry !== undefined;
  const file = isEntry ? (task?.allowed_files as unknown[])[Number(entry)] : undefined;
  const more = typeof file === "string" && file !== "" ? { value: file } : {};
  if (issue.code === "too_big") {
    const kind = issue.origin === "array" ? "too_many" : "too_long";
    return { kind, ...about, ...more, max: Number(issue.maximum) };
  }
  const kind = kindOf(issue, field);
  return kind === null ? undefined : { kind, ...about, ...more };
}

// Checks an already-parsed value (for example JSON.parse output).
export function validatePlan(value: unknown, rules: PlanRules): PlanCheck {
  const parsed = planSchema(rules).safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.join(".") ?? "";
    // Zod's own message for an extra field repeats the field name, which is agent text: leave it out.
    const message =
      issue?.code === "unrecognized_keys" ? "unexpected field" : (issue?.message ?? "unknown problem");
    return fail(`plan is invalid: ${where ? `${where}: ` : ""}${message}`, issue && problemOf(issue, value));
  }
  const tasks = parsed.data.tasks;
  const ids = new Set(tasks.map((t) => t.id));
  if (ids.size !== tasks.length) return fail("task ids must be unique");
  const created = (parsed.data as { new_agents?: NewAgent[] }).new_agents ?? [];
  const agentProblem = rules.newAgents ? findNewAgentProblem(tasks, created, rules.newAgents) : null;
  if (agentProblem) return fail(agentProblem);
  const found =
    findSecret(tasks) ?? findDuplicate(tasks) ?? findOverlap(tasks) ?? findDependencyProblem(tasks);
  if (found) return fail(found.reason, found.problem);
  return rules.newAgents ? { ok: true, tasks, newAgents: created } : { ok: true, tasks };
}

// The whole answer must be one JSON object, optionally inside a single ```json fence.
// Nothing else is allowed around it: no prose, no regex search for "something that looks like JSON".
export function parsePlanText(resultText: string | null, rules: PlanRules): PlanCheck {
  if (resultText === null || resultText.trim() === "") return fail("the agent gave no answer");
  let body = resultText.trim();
  const fenced = /^```json[ \t]*\r?\n([\s\S]*)\r?\n```$/.exec(body);
  if (fenced) body = fenced[1]!;
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return fail("the answer is not exactly one JSON object");
  }
  return validatePlan(value, rules);
}
