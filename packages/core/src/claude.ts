// Starts Claude Code headless and collects its stream-json events. startProgram is the part every
// command-line agent shares: full path, no shell, cleaned environment, bounded output.
import { spawn, type ChildProcess } from "node:child_process";
import { basename, isAbsolute, relative } from "node:path";
import { childEnv, executablePath } from "./exec-path.ts";
import type { Launch } from "./agents/adapter.ts";
import { holdConversation, type HeldConversation, type ConversationRules } from "./runner/conversation.ts";
import type { DoFileWork } from "./runner/file-tools.ts";
import { createLineSplitter, type ClaudeEvent } from "./stream.ts";

// Only the end of stderr is kept: that is where the error usually is, and a chatty
// process must not fill memory.
export const MAX_STDERR_CHARS = 64 * 1024;

// A prompt longer than this is sent on stdin instead of the command line. Windows limits a
// whole command line to 32,767 characters, and quoting can make the prompt longer still.
export const MAX_ARGV_PROMPT_CHARS = 8 * 1024;

// After the program exits, how long we keep reading its output. A background process it started
// can hold the output pipes open forever; a run must not hang on that.
export const PIPE_GRACE_MS = 2_000;

// Claude Code sessions on one computer can message each other by themselves. Those messages would
// skip this app's log, budgets and gates, so every agent refuses incoming ones and does not get
// the tools to find or message other sessions.
const MESSAGING_TOOLS = ["SendMessage", "ListAgents"];
const NO_MESSAGING_SETTINGS = JSON.stringify({
  crossSessionInbound: "refuse",
  permissions: { deny: MESSAGING_TOOLS },
});

export type RunOptions = {
  prompt: string;
  cwd: string;
  model?: string;
  resumeSessionId?: string;
  tools?: string[]; // built-in tools the agent may use
  // For untrusted work (the reviewer): keep file tools inside the working folder, load no
  // settings files from the project and no MCP servers, so a tricked agent cannot read or reach anything else.
  sandboxed?: boolean;
  // For agents without tools that only read what we send: also no CLAUDE.md, and no transcript.
  talkOnly?: boolean;
  // Headless runs have nobody to answer a permission question, so a builder needs its file edits
  // accepted up front. This is the only mode the app may ask for; never one that skips checks.
  permissionMode?: "acceptEdits";
  // Pictures to look at, as full paths in cwd. Claude Code opens them itself with Read, so this is for a tool
  // that has to be given them (BuilderJob).
  images?: string[];
};

// Session ids are UUIDs. Validating before use keeps a bad value from
// being passed to the CLI as something else (for example a flag).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function promptGoesOnStdin(prompt: string): boolean {
  return prompt.length > MAX_ARGV_PROMPT_CHARS;
}

export function buildArgs(opts: RunOptions): string[] {
  const args = ["-p", "--output-format", "stream-json", "--verbose"];
  // Passed as --settings because --restricted ignores the settings files but still reads this.
  // --disallowedTools is a second lock, in case a setting is ever renamed or ignored.
  args.push("--settings", NO_MESSAGING_SETTINGS, "--disallowedTools", MESSAGING_TOOLS.join(","));
  if (opts.model) args.push("--model", opts.model);
  if (opts.tools) args.push("--tools", opts.tools.join(","));
  if (opts.sandboxed) {
    // --restricted ignores the user, project and local settings files and confines file tools to the
    // working folder, so a project's .claude/settings.json (hooks, env, apiKeyHelper) is never
    // loaded. No --setting-sources: naming a source there could switch settings files back on.
    // --strict-mcp-config loads no MCP servers.
    // --no-session-persistence: otherwise Claude Code keeps its own copy of the conversation in the
    // user's profile, in which no secrets are hidden. The app never resumes a run.
    args.push("--restricted", "--strict-mcp-config", "--no-session-persistence");
  }
  if (opts.talkOnly) {
    // --safe-mode loads no CLAUDE.md. The app's data folder is inside its own project, so a parent
    // folder has one. --restricted alone did not load it in one real run; this makes sure.
    args.push("--safe-mode");
    if (!opts.sandboxed) args.push("--no-session-persistence");
  }
  if (opts.permissionMode !== undefined) {
    // Checked at run time too: the type alone would not stop a value read from data.
    if (opts.permissionMode !== "acceptEdits") throw new Error("permission mode must be acceptEdits");
    args.push("--permission-mode", opts.permissionMode);
  }
  if (opts.resumeSessionId !== undefined) {
    if (!UUID.test(opts.resumeSessionId)) throw new Error("resume id is not a UUID");
    args.push("--resume", opts.resumeSessionId);
  }
  // A long prompt is written to stdin instead (see claudeLaunch).
  if (promptGoesOnStdin(opts.prompt)) return args;
  // "--" ends the options, so a prompt starting with "-" is never read as a flag.
  args.push("--", opts.prompt);
  return args;
}

export function claudeLaunch(opts: RunOptions): Launch {
  return { args: buildArgs(opts), stdin: promptGoesOnStdin(opts.prompt) ? opts.prompt : undefined };
}

// Only these variables reach an agent. An allow-list, so a secret in our own environment
// (API keys, cloud or GitHub tokens) or something that changes how programs run (NODE_OPTIONS,
// GIT_DIR) is never passed on by accident. The profile folders stay: Claude Code keeps the
// user's login under USERPROFILE/.claude.
const ALLOWED_ENV = new Set(
  [
    "PATH",
    "PATHEXT",
    "SystemRoot",
    "SYSTEMDRIVE",
    "WINDIR",
    "COMSPEC",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "HOME",
    "HOMEDRIVE",
    "HOMEPATH",
    "APPDATA",
    "LOCALAPPDATA",
    "PROGRAMDATA",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "CommonProgramFiles",
    "USERNAME",
    "LANG",
    "TERM",
    "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE",
    "OS",
    "ALLUSERSPROFILE",
    "ProgramW6432",
    "NODE_EXTRA_CA_CERTS",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "TMPDIR",
    "USER",
    "SHELL",
  ].map((name) => name.toUpperCase()),
);
// Never passed, even if one is added to the list above by mistake. API keys are out because
// the only billing mode is the user's subscription.
const NEVER_ENV = /^(?:ANTHROPIC_.*|CLAUDE.*|GH_TOKEN|GITHUB_TOKEN|AWS_.*|NODE_OPTIONS|GIT_.*)$/i;
// Claude Code settings that hold no secret and that real runs may need (where git-bash is,
// where its config lives). Every other CLAUDE* variable stays out.
const CLAUDE_SETTINGS_ENV = new Set(["CLAUDE_CODE_GIT_BASH_PATH", "CLAUDE_CONFIG_DIR"]);

export function cleanEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const allowed = (key: string) => {
    const upper = key.toUpperCase();
    if (CLAUDE_SETTINGS_ENV.has(upper)) return true;
    if (NEVER_ENV.test(key)) return false;
    return ALLOWED_ENV.has(upper) || upper.startsWith("LC_") || upper.startsWith("XDG_");
  };
  const kept = Object.entries(env).filter(([key, value]) => value !== undefined && allowed(key));
  return childEnv(Object.fromEntries(kept));
}

// What a tool's adapter may add to the cleaned environment: the tool's own settings, nothing else.
export type ToolSettings = {
  toolId: string; // the adapter's id: "tool" may set TOOL_... only
  ownDir: string; // the app's folder for this one run
  values: Record<string, string>;
};

// These belong to others or change how programs run, whatever a tool is called.
const OTHERS_ENV = /^(?:XDG|NODE|BUN|DENO|LD|DYLD|NPM|PYTHON|JAVA|SSL|HTTP|HTTPS)_/i;

function mayAdd(name: string, value: unknown, { toolId, ownDir }: ToolSettings): boolean {
  if (typeof value !== "string" || value.includes("\0")) return false;
  // Where a tool looks for the user's settings: may only be pointed at the app's own folder.
  if (name === "XDG_CONFIG_HOME") {
    const inside = relative(ownDir, value);
    return isAbsolute(value) && inside !== "" && !inside.startsWith("..") && !isAbsolute(inside);
  }
  if (!/^[A-Z][A-Z0-9_]{1,60}$/.test(name) || !/^[a-z]{3,20}$/.test(toolId)) return false;
  if (NEVER_ENV.test(name) || OTHERS_ENV.test(name) || ALLOWED_ENV.has(name)) return false;
  return name.startsWith(`${toolId.toUpperCase()}_`);
}

// Adds to a cleaned environment, and never replaces it. One name that is not allowed refuses them all.
export function addSettings(cleaned: NodeJS.ProcessEnv, settings: ToolSettings): NodeJS.ProcessEnv {
  const added = Object.entries(settings.values);
  for (const [name, value] of added) {
    if (!mayAdd(name, value, settings)) throw new Error("the adapter may not set this variable");
  }
  // Windows sees "Path" and "PATH" as one variable, so an old one goes whatever its case.
  const names = new Set(added.map(([name]) => name));
  const kept = Object.entries(cleaned).filter(([name]) => !names.has(name.toUpperCase()));
  return Object.fromEntries([...kept, ...added]);
}

export type ProgramEnd = {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
  pipesHeld: boolean; // the program ended, but something it started still held its output open
};

export type ProgramHandle = {
  child: ChildProcess;
  // Output lines thrown away for being over the size limit (see stream.ts).
  droppedLines: () => number;
  // The program printed at least one line that is not a JSON object.
  printedOther: () => boolean;
  // Ends a conversation: from now on the program gets no answer, and no file is changed for it.
  hangUp: () => void;
  done: Promise<ProgramEnd>;
};

export type RunHandle = ProgramHandle & {
  // Only the init event and the latest result event are kept in memory; every event still goes
  // to onEvent as it arrives. eventCount() says how many there were in all.
  readonly events: ClaudeEvent[];
  eventCount: () => number;
  // Resolves the first time an event of this type arrives (or has arrived, for init and result).
  waitFor: (type: string) => Promise<ClaudeEvent>;
};

export type StartExtras = {
  // Called for every output line that is a JSON object, the moment it arrives (used to save events live).
  onEvent?: (event: ClaudeEvent) => void;
  // Arguments placed before the program's own arguments. Tests use this to run
  // `node fake-claude.mjs` instead of the real program.
  prefixArgs?: string[];
  // Only tests change this (see PIPE_GRACE_MS).
  pipeGraceMs?: number;
};

// Node's own spawn errors can quote the arguments, and the arguments hold the prompt.
// So only the error code goes into the message.
function startError(file: string, err: unknown): Error {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return new Error(`could not start ${basename(file)}: ${typeof code === "string" ? code : "unknown error"}`);
}

// `launch` is a function so that an error in it is reported like any other failed start: without
// its message, which could hold the prompt.
export type ProgramSpec = {
  cwd: string;
  launch: () => Launch;
  settings?: ToolSettings;
  doFileWork?: DoFileWork; // for a conversation; without it the program gets no files
  rules?: ConversationRules; // also only for a conversation
};

// `program` is a full path or a bare program name looked up in absolute PATH folders only.
// Throws (with no prompt in the message) if the program cannot be found or started.
export function startProgram(spec: ProgramSpec, program: string, extras: StartExtras = {}): ProgramHandle {
  const file = executablePath(program);
  let child: ChildProcess;
  let stdin: string | undefined;
  let conversation: Launch["conversation"];
  try {
    const launch = spec.launch();
    ({ stdin, conversation } = launch);
    const env = cleanEnv(process.env);
    child = spawn(file, [...(extras.prefixArgs ?? []), ...launch.args], {
      cwd: spec.cwd,
      env: spec.settings === undefined ? env : addSettings(env, spec.settings),
      shell: false, // never run through a shell: arguments go straight to the program
      stdio: [stdin === undefined && conversation === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      windowsHide: true,
      // On Linux and macOS the agent leads its own process group, so stop() can end everything
      // it started with one signal. Windows uses taskkill /T instead (see process-tree.ts).
      detached: process.platform !== "win32",
    });
  } catch (err) {
    throw startError(file, err);
  }

  // The program may exit before reading everything; that must not crash us.
  child.stdin?.on("error", () => {});
  if (stdin !== undefined && conversation === undefined) child.stdin!.end(stdin, "utf8");
  let held: HeldConversation | undefined;
  if (conversation !== undefined) {
    const out = {
      write: (text: string) => void child.stdin!.write(text, "utf8"),
      end: () => child.stdin!.end(),
    };
    held = holdConversation(conversation, out, spec.doFileWork, spec.rules);
  }

  const splitter = createLineSplitter();
  let stderr = "";
  let stderrCut = false;

  function handle(newEvents: ClaudeEvent[]) {
    for (const event of newEvents) {
      // Last-resort guard so a failing callback cannot break reading the stream.
      // Callers must handle their own errors: anything caught here is lost silently.
      try {
        extras.onEvent?.(event);
      } catch {
        // ignored on purpose
      }
      held?.hear(event); // after the log, so that what was asked is noted before it is done
    }
    // A question that got lost would never be answered, and both sides would wait for each other.
    if (splitter.droppedLines() > 0) held?.hangUp();
  }

  child.stdout!.setEncoding("utf8");
  child.stdout!.on("data", (chunk: string) => handle(splitter.push(chunk)));
  child.stderr!.setEncoding("utf8");
  child.stderr!.on("data", (chunk: string) => {
    stderr += chunk;
    if (stderr.length > MAX_STDERR_CHARS) {
      stderr = stderr.slice(-MAX_STDERR_CHARS);
      stderrCut = true;
    }
  });

  const done = new Promise<ProgramEnd>((resolve, reject) => {
    let settled = false;
    let exited = false;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (code: number | null, signal: NodeJS.Signals | null, pipesHeld = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(graceTimer);
      handle(splitter.flush());
      // The cut may have left half of a secret, which nothing would recognise: that line goes.
      if (stderrCut) stderr = stderr.slice(stderr.indexOf("\n") + 1);
      resolve({ code, signal, stderr, pipesHeld });
    };
    child.on("error", (err) => {
      if (settled || exited) return; // after an exit the run is over; the exit code tells the story
      settled = true;
      clearTimeout(graceTimer);
      reject(startError(file, err)); // e.g. the program could not be started
    });
    child.on("exit", (code, signal) => {
      exited = true;
      held?.hangUp();
      // Normally "close" follows at once. If a process the agent started still holds the
      // output pipes, stop reading after a short grace time instead of waiting forever.
      graceTimer = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish(code, signal, true);
      }, extras.pipeGraceMs ?? PIPE_GRACE_MS);
    });
    child.on("close", (code, signal) => finish(code, signal));
  });

  return {
    child,
    done,
    droppedLines: () => splitter.droppedLines(),
    printedOther: () => splitter.badLines.length > 0,
    hangUp: () => held?.hangUp(),
  };
}

// Remembers only the first init event and the latest result event, so a long run cannot fill memory.
export function createEventKeeper(): { add: (event: ClaudeEvent) => void; events: () => ClaudeEvent[] } {
  let init: ClaudeEvent | null = null;
  let result: ClaudeEvent | null = null;
  return {
    add(event) {
      if (init === null && event.type === "system" && event.subtype === "init") init = event;
      if (event.type === "result") result = event;
    },
    events: () => [init, result].filter((e): e is ClaudeEvent => e !== null),
  };
}

export function startClaude(opts: RunOptions, claudePath = "claude", extras: StartExtras = {}): RunHandle {
  const keeper = createEventKeeper();
  let count = 0;
  const waiters: { type: string; resolve: (e: ClaudeEvent) => void }[] = [];

  function onEvent(event: ClaudeEvent) {
    count++;
    keeper.add(event);
    try {
      extras.onEvent?.(event);
    } catch {
      // ignored on purpose, as in startProgram: whoever waits below must still be told
    }
    for (const w of waiters.filter((w) => w.type === event.type)) {
      w.resolve(event);
      waiters.splice(waiters.indexOf(w), 1);
    }
  }
  const spec = { cwd: opts.cwd, launch: () => claudeLaunch(opts) };
  const handle = startProgram(spec, claudePath, { ...extras, onEvent });

  function waitFor(type: string): Promise<ClaudeEvent> {
    const seen = keeper.events().find((e) => e.type === type);
    if (seen) return Promise.resolve(seen);
    return new Promise((resolve) => waiters.push({ type, resolve }));
  }

  return {
    ...handle,
    get events() {
      return keeper.events();
    },
    eventCount: () => count,
    waitFor,
  };
}
