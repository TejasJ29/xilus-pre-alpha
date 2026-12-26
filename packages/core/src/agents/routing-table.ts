// Who gets what (SPEC section 14a). Data only; edit it here when a better agent comes along.
//
// A choice is an adapter id ("claude": any of its agents) or one agent id ("claude-haiku"). Names of
// tools that are not connected yet are fine: they are skipped until their adapter exists.
// GitHub work is not in the table on purpose: only the app pushes and merges, never an agent.
export type WorkRoute = { work: string; description: string; firstChoice: string; backup: string };

export const ROUTING_TABLE: WorkRoute[] = [
  { work: "ui-design", description: "screens, layout and style", firstChoice: "codex", backup: "claude" },
  { work: "coding", description: "code and tests", firstChoice: "claude", backup: "codex" },
  {
    work: "documentation",
    description: "README files, guides and comments",
    firstChoice: "opencode",
    backup: "claude-haiku",
  },
];
