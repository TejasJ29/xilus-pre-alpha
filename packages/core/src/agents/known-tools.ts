// The AI command-line tools the Connectors page shows. Data only. A tool can be used for work only when
// an adapter with the same id exists; the others are shown as "not supported yet".
//
// Install commands and links are fixed texts from the makers' own documentation, for the user to copy.
// The app never runs them. Null: not certain enough to state one.

export type KnownTool = {
  id: string;
  name: string;
  maker: string;
  job: string;
  program: string; // a bare name, as in AgentAdapter
  versionArgs: string[];
  installCommand: { windows: string; other: string } | null;
  installUrl: string | null;
  note?: string; // what the user should know before installing it
  signIn?: {
    command: string;
    // How to ask whether the user is signed in, if there is a safe way. `helpArgs` comes first: a version
    // without the command could take the words as a prompt, so it is only run when the help text shows
    // the command exists.
    // `noSays`: for a tool that answers in words. It means no when it ends with an error and prints this as a
    // line, and yes when it ends well. Without it the answer is JSON with "loggedIn".
    ask?: { helpArgs: string[]; helpSays: string; statusArgs: string[]; noSays?: string };
  };
};

export const KNOWN_TOOLS: KnownTool[] = [
  {
    id: "claude",
    name: "Claude Code",
    maker: "Anthropic",
    job: "Lead and coding",
    program: "claude",
    versionArgs: ["--version"],
    installCommand: {
      windows: "irm https://claude.ai/install.ps1 | iex",
      other: "curl -fsSL https://claude.ai/install.sh | bash",
    },
    installUrl: "https://code.claude.com/docs/en/setup",
    signIn: {
      command: "claude auth login",
      ask: {
        helpArgs: ["auth", "status", "--help"],
        helpSays: "Usage: claude auth status",
        statusArgs: ["auth", "status", "--json"],
      },
    },
  },
  {
    id: "opencode",
    name: "OpenCode",
    maker: "OpenCode",
    job: "Documentation",
    program: "opencode",
    versionArgs: ["--version"],
    // From the README of the version the adapter was measured with. On Windows npm would install a script,
    // which the app cannot start.
    installCommand: {
      windows: "scoop install opencode",
      other: "curl -fsSL https://opencode.ai/install | bash",
    },
    installUrl: "https://opencode.ai/docs/",
    note: "This app was tested with OpenCode 1.19.6. If a newer one works differently, the app refuses it until it has been adapted.",
    signIn: { command: "opencode auth login" },
  },
  {
    id: "codex",
    name: "Codex",
    maker: "OpenAI",
    job: "UI design",
    program: "codex",
    versionArgs: ["--version"],
    installCommand: {
      windows: 'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"',
      other: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
    },
    installUrl: "https://github.com/openai/codex",
    note: "This app was tested with Codex 0.180.0. If a newer one works differently, the app refuses it until it has been adapted.",
    // Where it signs in to is in codex-adapter.ts: a folder of this app.
    signIn: {
      command: "codex login",
      ask: {
        helpArgs: ["login", "--help"],
        helpSays: "Show login status",
        statusArgs: ["login", "status"],
        noSays: "Not logged in",
      },
    },
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    maker: "Google",
    job: "Job not decided",
    program: "gemini",
    versionArgs: ["--version"],
    installCommand: {
      windows: "npm install -g @google/gemini-cli",
      other: "npm install -g @google/gemini-cli",
    },
    installUrl: "https://github.com/google-gemini/gemini-cli",
    note: "Since June 18, 2026 Google offers it only to companies and for paid keys. For personal accounts Google has Antigravity instead.",
  },
  {
    id: "antigravity",
    name: "Antigravity",
    maker: "Google",
    job: "Job not decided",
    program: "agy",
    versionArgs: ["--version"],
    installCommand: null,
    installUrl: "https://antigravity.google/",
  },
];
