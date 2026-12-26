// Made-up plans for the tests of this folder.
import { runFromPlan, type FinalView, type LiveTask, type Plan, type Run } from "../../tessera/runs.ts";

export const aTask = (id: string, changes: Record<string, unknown> = {}): LiveTask => ({
  ...{ id, goal: `goal ${id}`, role: "frontend", assignedAgent: "claude-sonnet", status: "todo" },
  ...{ dependencies: [], waitingFor: [], blockedReason: null, secrets: null, paused: null, review: null },
  ...{ failedReviews: 0, submittedCommit: null, checkFiles: [] },
  ...changes,
});

export const aFinal = (state: string, changes: Record<string, unknown> = {}): FinalView => ({
  ...{ state, branch: "main", candidate: null, planTip: null, reason: null, findings: null },
  ...{ contents: null, mainSince: null, paused: null, undo: null },
  ...changes,
});

export function aRun(
  tasks: LiveTask[],
  final: FinalView | null = null,
  changes: Partial<Plan> = {},
  leadDecides = false,
): Run {
  const planned = tasks.map(({ id, goal }) => ({
    ...{ id: `p-${id}`, goal, allowed_files: ["a.ts"], acceptance_test: "npm test", dependencies: [] },
    ...{ role: "frontend", assigned_agent: "claude-sonnet", assignment_reason: "fits" },
  }));
  const plan: Plan = {
    ...{ id: "plan-1", goal: "a website", template: "web-dev", status: "approved", error: null },
    ...{ revision: 1, createdAt: "2026-01-01T10:00:00Z", tasks: planned, liveTasks: tasks, final },
    ...changes,
  };
  return runFromPlan(plan, { leadDecides });
}
