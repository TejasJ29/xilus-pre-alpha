// Reads what `opencode run --format json` prints: one JSON object on each line, with a `type` and a
// `part`. The content is untrusted, so every field is checked and anything unknown is skipped.
import type { AgentEvent, LimitsCheck, LimitsReader } from "./adapter.ts";

// The tools of a builder, by OpenCode's names. File tools only, as for a Claude builder.
export const OPENCODE_TOOLS: ReadonlySet<string> = new Set(["read", "glob", "grep", "edit", "write"]);
const CHANGES_FILES: ReadonlySet<string> = new Set(["edit", "write"]);

// How OpenCode answers when the AI asks for a tool that this run does not have. It names the ones it has.
const NOT_THERE =
  // eslint-disable-next-line security/detect-unsafe-regex -- anchored, and a comma starts every repeat
  /^Model tried to call unavailable tool '[^'\n]{1,100}'\. Available tools: ([\w-]+(?:, [\w-]+)*)\.$/;

const ID = /^[\w-]{1,100}$/;
const WORD = /^[\w-]{1,40}$/;

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const objectOf = (value: unknown): Json => (isObject(value) ? value : {});
const textOf = (value: unknown) => (typeof value === "string" ? value : "");
const countOf = (value: unknown) => (typeof value === "number" && value >= 0 ? value : 0);
// Never put unknown text from the tool in a reason or an id.
const wordOf = (value: unknown) => (typeof value === "string" && WORD.test(value) ? value : "unknown");

const noUsage = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, steps: 0 });

// A tool can also end in an error after it ran, so an error alone proves nothing. Any other wording, also
// a new one of OpenCode, counts as "it ran": then the work is blocked, which is the safe side.
function neverRan(error: string): boolean {
  const available = NOT_THERE.exec(error)?.[1]?.split(", ") ?? [];
  return available.length > 0 && available.every((tool) => OPENCODE_TOOLS.has(tool));
}

export function createOpencodeReader(): LimitsReader {
  let sessionId: string | null = null;
  let pieces: string[] = []; // the text of this step that is not logged yet
  let stepText = ""; // all the text of this step
  let resultText: string | null = null;
  let isError = false;
  let sawStep = false;
  let forbidden: string | null = null;
  let usage = noUsage();

  // One message for all the pieces, because a secret cut in two would not be recognised.
  function takeText(): AgentEvent[] {
    const text = pieces.join("");
    pieces = [];
    return text.trim() === "" ? [] : [{ type: "agent_message", payload: { text } }];
  }

  // The app counts one usage_recorded for each run, with these names for the tokens.
  function takeUsage(): AgentEvent {
    const { input, output, cacheRead, cacheWrite, cost, steps } = usage;
    usage = noUsage();
    const tokens = {
      input_tokens: input,
      output_tokens: output,
      cache_read_input_tokens: cacheRead,
      cache_creation_input_tokens: cacheWrite,
    };
    const payload = { sessionId, costUsd: cost, usage: tokens, durationMs: null, numTurns: steps, isError };
    return { type: "usage_recorded", payload };
  }

  // Comes when a tool is done or was refused.
  function readTool(part: Json): AgentEvent[] {
    const state = objectOf(part.state);
    const input = objectOf(state.input);
    const tool = wordOf(part.tool);
    const toolUseId = typeof part.callID === "string" && ID.test(part.callID) ? part.callID : null;
    const events: AgentEvent[] = [{ type: "tool_called", payload: { tool, toolUseId, input } }];
    const isAllowed = OPENCODE_TOOLS.has(tool);
    if (state.status === "error") {
      const message = textOf(state.error);
      if (!isAllowed && !neverRan(message)) forbidden ??= tool;
      return [...events, { type: "error", payload: { kind: "tool", toolUseId, message } }];
    }
    // Anything but a refusal means that the tool ran.
    if (!isAllowed) forbidden ??= tool;
    if (CHANGES_FILES.has(tool) && textOf(input.filePath) !== "") {
      events.push({ type: "file_changed", payload: { path: input.filePath, tool } });
    }
    return events;
  }

  function endStep(part: Json): AgentEvent[] {
    const tokens = objectOf(part.tokens);
    const cache = objectOf(tokens.cache);
    usage.input += countOf(tokens.input);
    usage.output += countOf(tokens.output) + countOf(tokens.reasoning);
    usage.cacheRead += countOf(cache.read);
    usage.cacheWrite += countOf(cache.write);
    usage.cost += countOf(part.cost);
    usage.steps++;
    if (part.reason === "tool-calls") return []; // it goes on with what the tools gave
    // Only "stop" is a whole answer; "length" for example is one that was cut off.
    if (part.reason === "stop") {
      resultText = stepText.trim() === "" ? null : stepText;
      return [takeUsage()];
    }
    isError = true;
    resultText = null;
    const message = `the answer did not end normally (${wordOf(part.reason)})`;
    return [takeUsage(), { type: "error", payload: { kind: "result", message } }];
  }

  function readError(line: Json): AgentEvent[] {
    isError = true;
    const error = objectOf(line.error);
    const message = textOf(objectOf(error.data).message) || textOf(error.name) || "unknown error";
    return [takeUsage(), { type: "error", payload: { kind: "result", message } }];
  }

  function read(line: Json): AgentEvent[] {
    if (sessionId === null && typeof line.sessionID === "string" && ID.test(line.sessionID)) {
      sessionId = line.sessionID;
    }
    const part = objectOf(line.part);
    switch (line.type) {
      case "step_start":
        sawStep = true;
        stepText = "";
        resultText = null; // whatever came before was not the end
        return takeText();
      case "text":
        pieces.push(textOf(part.text));
        stepText += textOf(part.text);
        return [];
      case "tool_use":
        return [...takeText(), ...readTool(part)];
      case "step_finish":
        return [...takeText(), ...endStep(part)];
      case "error":
        return [...takeText(), ...readError(line)];
      default:
        return [];
    }
  }

  // Half of the answer: the runner asked the tool itself just before the run (see opencode-adapter.ts).
  // The output never says which tools a run had, only which ones it used.
  function limits(): LimitsCheck {
    if (forbidden !== null) {
      return { kind: "broken", reason: `the builder used a tool it must not have: ${forbidden}` };
    }
    return sawStep ? { kind: "kept" } : { kind: "missing", reason: "the builder did not report its work" };
  }

  return { read, outcome: () => ({ sessionId, resultText, isError }), limits };
}
