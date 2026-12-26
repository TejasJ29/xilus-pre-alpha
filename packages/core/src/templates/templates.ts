// The project templates the user picks from before sending a goal (SPEC 3a).
// Plain data: a template says which roles a project gets and what each may touch.
// The file globs are starting guesses about a project's layout; nothing enforces them yet.

export const ROLE_MODELS = ["haiku", "sonnet", "opus"] as const;
export const ROLE_CLIS = ["claude"] as const;
export const ROLE_PERMISSIONS = ["read-only", "edit"] as const;

export type Role = {
  id: string;
  name: string;
  description: string; // one sentence; the lead picks roles by it and the builder reads it
  model: (typeof ROLE_MODELS)[number];
  cli: (typeof ROLE_CLIS)[number];
  permissions: (typeof ROLE_PERMISSIONS)[number];
  allowedFiles: string[];
  skills: string[]; // ids of advice files in ./skills
  isAdded?: boolean; // not from a template: the user or the lead made it up for one plan
};

export type Template = {
  id: string;
  name: string;
  description: string;
  kind: "build" | "chat"; // a chat template never creates tasks
  roles: Role[];
};

// The lead and reviewer only read, so they may see the whole project.
const lead: Role = {
  id: "lead",
  name: "Lead",
  description: "Splits the goal into tasks.",
  model: "opus",
  cli: "claude",
  permissions: "read-only",
  allowedFiles: ["**"],
  skills: ["task-splitting", "acceptance-tests"],
};

const reviewer: Role = {
  id: "reviewer",
  name: "Reviewer",
  description: "Checks finished work.",
  model: "sonnet",
  cli: "claude",
  permissions: "read-only",
  allowedFiles: ["**"],
  skills: ["bug-review", "security-review"],
};

// Builders edit, so two of them in one template must never claim the same files.
function builder(
  id: string,
  name: string,
  description: string,
  allowedFiles: string[],
  skills: string[],
): Role {
  return { id, name, description, model: "sonnet", cli: "claude", permissions: "edit", allowedFiles, skills };
}

export const TEMPLATES: Template[] = [
  {
    id: "web-dev",
    name: "Web development",
    description: "A website or web app with a frontend and a backend.",
    kind: "build",
    roles: [
      lead,
      builder(
        "frontend",
        "Frontend builder",
        "Pages, forms, styling and everything else the user sees in the browser.",
        ["src/web/**", "public/**", "tests/web/**"],
        [
          "accessible-forms",
          "page-layout",
          "ui-states",
          "fixing-bugs",
          "refactoring",
          "interactive-controls",
          "motion",
          "colour-and-contrast",
        ],
      ),
      builder(
        "backend",
        "Backend builder",
        "Server code: routes, data storage and business rules.",
        ["src/server/**", "tests/server/**"],
        [
          "input-validation",
          "api-errors",
          "writing-tests",
          "fixing-bugs",
          "database-changes",
          "sign-in-and-access",
          "safe-reruns",
          "calling-services",
        ],
      ),
      reviewer,
    ],
  },
  {
    id: "data-science",
    name: "Data science",
    description: "Data pipelines, analysis and notebooks.",
    kind: "build",
    roles: [
      lead,
      builder(
        "pipeline",
        "Pipeline builder",
        "Loading, cleaning and transforming data.",
        ["src/pipeline/**", "tests/**"],
        [
          "data-cleaning",
          "input-validation",
          "writing-tests",
          "fixing-bugs",
          "safe-reruns",
          "calling-services",
          "changing-shared-formats",
          "large-data-speed",
        ],
      ),
      builder(
        "analyst",
        "Analysis builder",
        "Analysis, charts and notebooks that use the prepared data.",
        ["src/analysis/**", "notebooks/**"],
        [
          "reproducible-analysis",
          "clear-charts",
          "data-cleaning",
          "fixing-bugs",
          "large-data-speed",
          "metric-calculations",
          "written-findings",
        ],
      ),
      reviewer,
    ],
  },
  {
    id: "security-tool",
    name: "Security tool",
    description: "A defensive security tool, with a careful review step.",
    kind: "build",
    roles: [
      lead,
      builder(
        "builder",
        "Builder",
        "All code and tests of the security tool.",
        ["src/**", "tests/**"],
        [
          "safe-input-handling",
          "input-validation",
          "writing-tests",
          "fixing-bugs",
          "refactoring",
          "detection-rules",
          "command-line-tools",
          "config-and-secrets",
        ],
      ),
      reviewer,
    ],
  },
  {
    id: "mobile",
    name: "Mobile app",
    description: "An app for phones.",
    kind: "build",
    roles: [
      lead,
      builder(
        "app",
        "App builder",
        "The app's screens, logic and tests.",
        ["app/**", "src/**", "tests/**"],
        [
          "small-screen-layout",
          "offline-states",
          "ui-states",
          "accessible-forms",
          "fixing-bugs",
          "motion",
          "colour-and-contrast",
          "app-interruptions",
        ],
      ),
      reviewer,
    ],
  },
  {
    id: "custom",
    name: "Custom",
    description: "A starting point with no editing roles yet.",
    kind: "build",
    roles: [lead, reviewer],
  },
  {
    id: "just-chat",
    name: "Just chat",
    description: "Just talk or ask questions. It cannot see your project, and no tasks are created.",
    kind: "chat",
    roles: [
      {
        id: "chat",
        name: "Chat",
        description: "Answers questions. It cannot see the project.",
        model: "sonnet",
        cli: "claude",
        permissions: "read-only",
        allowedFiles: ["**"],
        skills: ["clear-explanations", "answering-from-code"],
      },
    ],
  },
];

export function findTemplate(id: string): Template | null {
  return TEMPLATES.find((template) => template.id === id) ?? null;
}
