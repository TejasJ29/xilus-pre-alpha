// What the app needs to know about one command-line tool to use it as a builder.
//
// An adapter only describes the tool: how to start it and how to read what it prints. The rules are
// not here, so no adapter can weaken them: own worktree, time limit, stop, event log and cleaning
// are in runner/run-agent.ts; allowed files, .git checks and the commit in run/.
import type { PlanLimit } from "../storage/tool-usage.ts";
import type { FileAnswer, FileWork } from "../runner/file-tools.ts";
import type { EventType } from "../storage/events.ts";

// For a program that is not given everything at once, but asks and answers, with one JSON object on each
// line. The adapter only says what comes next; the runner sends it and does the work (runner/conversation.ts).
export type Conversation = {
  opening: object[];
  // Called for every line of the program that is a JSON object. The content is untrusted. An error in here
  // ends the conversation.
  next: (line: Record<string, unknown>) => Reply;
};
export type Reply = {
  send?: object[];
  // The program asks for a file tool. The app does it in the agent's worktree and sends what `answer` makes
  // of the result.
  work?: FileWork & { answer: (result: FileAnswer) => object };
  isOver?: boolean; // nothing more to say: the program should end now
  givesTask?: boolean; // `send` holds the task: the runner asks a last time whether it may still begin
  // The program did not show its limits, or did something it must not do. It is ended, nothing of `send` goes
  // to it, and its work is never used. The user reads this text.
  refusal?: string;
};

// What to pass to the program. A prompt too long for a Windows command line goes on stdin.
export type Launch = { args: string[]; stdin?: string; conversation?: Conversation };

// One thing the agent did. Give the text as it is: the app hides secrets and adds the ids itself.
export type AgentEvent = {
  type: Extract<EventType, "agent_message" | "tool_called" | "file_changed" | "usage_recorded" | "error">;
  payload: Record<string, unknown>;
};

export type ReaderOutcome = {
  sessionId: string | null;
  resultText: string | null; // the agent's final answer, if it gave one
  isError: boolean; // the agent itself said that it failed
};

// Follows the output of one run. `read` gets every output line that is a JSON object; other lines
// are dropped. The content is untrusted.
export type OutputReader = {
  read: (line: Record<string, unknown>) => AgentEvent[];
  outcome: () => ReaderOutcome;
};

// Did the run really have only file tools inside its worktree? Answer from what the tool reported,
// never from what we asked for. "missing": it did not report anything. Only "kept" lets a task go on.
export type LimitsCheck = { kind: "kept" } | { kind: "broken" | "missing"; reason: string };
export type LimitsReader = OutputReader & { limits: () => LimitsCheck };

// One choice the lead has, such as "claude-haiku": a tool with one of its models.
export type AgentChoice = {
  id: string;
  name: string;
  bestFor: string; // completes "use it for ..." in the lead's prompt
  model: string; // "" when the user has to choose it first (see ModelPick)
};

// One model the user can choose, with its price in dollars for a million tokens if the tool gave one.
export type ModelOffer = { id: string; price: { input: number; output: number } | null };

// For a tool that works with models of many companies. It stays off until the user has read what that
// means, has chosen a model and said yes (agents/connections.ts).
export type ModelPick = {
  // The question which models there are. It must never call an AI. Settings and files as in LimitsProof.
  args: string[];
  files: (ownDir: string) => Record<string, string>;
  settings: (ownDir: string) => Record<string, string>;
  read: (answer: string) => ModelOffer[]; // the answer is untrusted
  isModel: (id: string) => boolean; // is this a name that may go on the tool's command line?
  // Which company gets the project's code with this model, as the tool calls it ("maker" in "maker/x").
  companyOf: (id: string) => string;
  ownCompany: string; // its models may work without a sign-in
};

export type BuilderJob = {
  prompt: string;
  cwd: string;
  model: string;
  // For the Lead, the reviewer and the chat (runner/run-reader.ts): only tools that read. Either the tool gets
  // its files from the app, which refuses the others whatever the adapter does, or its proof shows it.
  readOnly?: boolean;
  images?: string[]; // full paths of pictures that belong to the prompt
};

// What a proof works with. `ownDir` is a folder of the app, outside the worktree: empty before the first
// question, and removed after the run.
export type ProofPlace = { cwd: string; ownDir: string; model: string; readOnly?: boolean };

// For a tool whose limits come from its settings and whose output does not say what a run could do.
// The adapter only describes this. The runner does it, every time, and never starts the tool when a
// part of it is missing, fails or is not "kept" (runner/run-agent.ts).
export type LimitsProof = {
  // The tool goes through links to other folders, so a worktree with a link in it is refused.
  followsLinks: boolean;
  // The program gets no files of the project: it starts in an empty folder in ownDir, and asks the app for
  // each file (see Conversation). So nothing in the project can change what it does.
  startsApart?: boolean;
  // With `readOnly` in the place, the questions also show that it cannot change a file.
  provesReading?: boolean;
  // Names in the top folder of the worktree from which the tool takes settings or programs that nothing
  // can switch off. A worktree with one of them is refused. Upper and lower case count as the same.
  refuses: string[];
  // Looked at before anything of the tool starts, and once more before it gets the task: why it may not, or
  // null. For what the tool obeys and does not tell about.
  problem?: () => string | null;
  // Put in ownDir before the first question: path inside ownDir -> text.
  files: (place: ProofPlace) => Record<string, string>;
  // Added to the cleaned environment, for the questions and for the run. Only names that start with
  // the adapter's id ("TOOL_..."), and XDG_CONFIG_HOME with a folder in ownDir (see addSettings).
  settings: (place: ProofPlace) => Record<string, string>;
  // Asked one after the other, right before the run. Each must never call an AI. `answer` is all the
  // tool printed; it may hold private settings, so a reason must not quote more of it than a name.
  questions: {
    args: string[];
    conversation?: (place: ProofPlace) => Conversation; // it can ask for no files
    check: (answer: string, place: ProofPlace) => LimitsCheck;
  }[];
};

export type AgentAdapter = {
  id: string;
  name: string;
  program: string; // a bare name, looked up in absolute PATH folders only
  versionArgs: string[]; // must only print something and exit 0, never call an AI
  agents: AgentChoice[];
  // Must ask for no more than a Claude builder gets: read and edit files, no commands, no web.
  launch: (job: BuilderJob) => Launch;
  createReader: () => LimitsReader;
  // Takes out what the tool's own error messages say about the user's account, before they are saved.
  hideAccount?: (text: string) => string;
  // While the Lead is one of its models, it works whatever is switched off here, and one of the tool's
  // agents has to stay on. It has a switch for each of them and none for the whole tool.
  canLead?: boolean;
  // It can also be the Lead, the reviewer or the chat, if the user chooses it (agents/crew.ts).
  canThink?: boolean;
  // What a line of its output says about the limits of the user's plan. Only shown to the user.
  planLimits?: (line: Record<string, unknown>) => PlanLimit[];
  // For a tool whose sign-in lies beside its settings: a folder of the app, so that a run takes nothing from
  // the settings the user has for their own work. The variable tells the tool where it is. The user signs in
  // there with the tool's own command, and the app never opens what the tool keeps in it.
  signInFolder?: { variable: string; path: string };
  modelPick?: ModelPick;
  proof?: LimitsProof; // not needed when every run reports its own tools, as Claude Code does
};
