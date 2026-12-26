// Turns one Claude Code stream event into zero or more event-log entries.
// Pure functions: no I/O, so they are easy to test. The input is untrusted, so
// every field is checked and anything unexpected is skipped instead of thrown.
import type { AgentEvent, OutputReader } from "../agents/adapter.ts";
import { createEventKeeper } from "../claude.ts";
import { summarize, type ClaudeEvent } from "../stream.ts";
import { WINDOWS, type WindowName, type WindowReading } from "../storage/allowance.ts";
import type { NewEvent } from "../storage/events.ts";
import { cleanPayload } from "./redact.ts";

type Ctx = { agentId: string | null; taskId: string | null };

// All an agent's output may put in the log. The other types (task_submitted, review_result, ...) are
// decisions of the app or the user, so no agent and no adapter can write them.
const AGENT_EVENT_TYPES: ReadonlySet<string> = new Set<AgentEvent["type"]>([
  "agent_message",
  "tool_called",
  "file_changed",
  "usage_recorded",
  "error",
]);

// The rules for every agent's events: only the types above, secrets hidden, and the ids are the
// app's own. An event that breaks the first rule is left out.
export function cleanEvents(events: AgentEvent[], ctx: Ctx): NewEvent[] {
  return events
    .filter((event) => AGENT_EVENT_TYPES.has(event.type))
    .map(({ type, payload }) => ({
      agentId: ctx.agentId,
      taskId: ctx.taskId,
      type,
      payload: cleanPayload(payload),
    }));
}

const FILE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

// Tool-use and session ids are short word-and-dash strings. Anything else is stored as null
// (and counted in invalidIds), so an agent cannot stuff text or markup into an id field.
const ID = /^[\w-]{1,100}$/;

type BadIds = { count: number };

function idOrNull(value: unknown, bad: BadIds): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string" && ID.test(value)) return value;
  bad.count++;
  return null;
}

// Adds invalidIds to a payload only when an id was thrown away.
function withBadIds(payload: Record<string, unknown>, bad: BadIds): Record<string, unknown> {
  return bad.count > 0 ? { ...payload, invalidIds: bad.count } : payload;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function contentBlocks(event: ClaudeEvent): Record<string, unknown>[] {
  const message = event.message;
  if (!isObject(message) || !Array.isArray(message.content)) return [];
  return message.content.filter(isObject);
}

// A tool_result's content is a string or a list of {type:"text", text} blocks.
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter(isObject)
      .map((b) => (typeof b.text === "string" ? b.text : ""))
      .join("\n");
  }
  return "";
}

function fromAssistant(event: ClaudeEvent): AgentEvent[] {
  const out: AgentEvent[] = [];
  for (const block of contentBlocks(event)) {
    if (block.type === "text" && typeof block.text === "string") {
      out.push({ type: "agent_message", payload: { text: block.text } });
    } else if (block.type === "tool_use" && typeof block.name === "string") {
      const input = isObject(block.input) ? block.input : {};
      const bad: BadIds = { count: 0 };
      const toolUseId = idOrNull(block.id, bad);
      out.push({
        type: "tool_called",
        payload: withBadIds({ tool: block.name, toolUseId, input }, bad),
      });
      const path = input.file_path ?? input.notebook_path;
      if (FILE_TOOLS.has(block.name) && typeof path === "string" && path !== "") {
        out.push({ type: "file_changed", payload: { path, tool: block.name } });
      }
    }
  }
  return out;
}

function fromUser(event: ClaudeEvent): AgentEvent[] {
  const out: AgentEvent[] = [];
  for (const block of contentBlocks(event)) {
    if (block.type === "tool_result" && block.is_error === true) {
      const bad: BadIds = { count: 0 };
      const toolUseId = idOrNull(block.tool_use_id, bad);
      out.push({
        type: "error",
        payload: withBadIds({ kind: "tool", toolUseId, message: resultText(block.content) }, bad),
      });
    }
  }
  return out;
}

function fromResult(event: ClaudeEvent): AgentEvent[] {
  const isError = event.is_error === true;
  const bad: BadIds = { count: 0 };
  const out: AgentEvent[] = [
    {
      type: "usage_recorded",
      payload: withBadIds(
        {
          sessionId: idOrNull(event.session_id, bad),
          costUsd: typeof event.total_cost_usd === "number" ? event.total_cost_usd : null,
          usage: event.usage ?? null,
          durationMs: typeof event.duration_ms === "number" ? event.duration_ms : null,
          numTurns: typeof event.num_turns === "number" ? event.num_turns : null,
          isError,
        },
        bad,
      ),
    },
  ];
  if (isError) {
    const message = typeof event.result === "string" ? event.result : String(event.subtype ?? "error");
    out.push({ type: "error", payload: { kind: "result", message } });
  }
  return out;
}

// Not cleaned yet: cleanEvents does that, for every agent in the same way.
function readClaudeEvent(event: ClaudeEvent): AgentEvent[] {
  try {
    if (!isObject(event)) return [];
    if (event.type === "assistant") return fromAssistant(event);
    if (event.type === "user") return fromUser(event);
    if (event.type === "result") return fromResult(event);
    return [];
  } catch {
    return []; // malformed input must never crash the runner
  }
}

const HOUR_S = 60 * 60;
// A reset further away than this (in seconds) cannot belong to a 5-hour or weekly window.
const MAX_RESET_AHEAD_S = 8 * 24 * HOUR_S;

// Claude Code gives a fraction (0.46 = 46%), but its docs do not say so clearly. So up to 1.5 is read
// as a fraction and a bigger number as a percentage.
function percentOf(utilization: unknown, status: unknown): number | null {
  if (typeof utilization !== "number" || !(utilization >= 0 && utilization <= 200)) return null;
  // Full, but Claude does not even warn: more likely 1% in a changed format, which must not pause a week.
  if (utilization >= 1 && utilization <= 1.5 && status === "allowed") return null;
  const percent = utilization <= 1.5 ? utilization * 100 : utilization;
  return Math.round(percent * 10) / 10;
}

// One window's numbers, or null if the time of its reset is unusable: without it nobody would know
// when a pause ends.
function windowReading(window: WindowName, given: Record<string, unknown>, now: Date): WindowReading | null {
  const { resetsAt, status, utilization, isUsingOverage } = given;
  const nowS = now.getTime() / 1000;
  // Paid extra usage goes on after the limit, so that is no refusal.
  const rejected = status === "rejected" && isUsingOverage !== true;
  const isUsable =
    typeof resetsAt === "number" && resetsAt >= nowS - HOUR_S && resetsAt <= nowS + MAX_RESET_AHEAD_S;
  // A refusal always counts: allowance.ts then pauses for some minutes, and a clock that is far off
  // cannot make every start fail.
  if (!isUsable && !rejected) return null;
  const reset = isUsable ? new Date(resetsAt * 1000) : now;
  return { window, percent: percentOf(utilization, status), rejected, resetsAt: reset.toISOString() };
}

// What a rate_limit_event line says about the user's allowance. Empty for every other line.
export function readAllowanceEvent(line: unknown, now = new Date()): WindowReading[] {
  if (!isObject(line) || line.type !== "rate_limit_event" || !isObject(line.rate_limit_info)) return [];
  const info = line.rate_limit_info;
  const type = typeof info.rateLimitType === "string" ? info.rateLimitType : "";
  // Not documented and may be missing; the fields of `info` itself then describe one window.
  const all = isObject(info.unifiedWindows) ? info.unifiedWindows : {};
  const isRefusal = info.status === "rejected" && info.isUsingOverage !== true;
  const found = new Map<WindowName, WindowReading>();
  for (const window of WINDOWS) {
    // eslint-disable-next-line security/detect-object-injection -- one of the two names in WINDOWS
    const listed = all[window];
    let reading = isObject(listed) ? windowReading(window, listed, now) : null;
    if (type === window) {
      reading ??= windowReading(window, info, now);
      if (reading !== null && isRefusal) reading.rejected = true;
    }
    if (reading !== null) found.set(window, reading);
  }
  // One model's weekly limit (seven_day_opus, ...) only matters once it refuses. Its percentage is
  // not the week's, so none is given.
  if (type.startsWith("seven_day_") && isRefusal && !found.get("seven_day")?.rejected) {
    const reading = windowReading("seven_day", { ...info, utilization: null }, now);
    if (reading !== null) found.set("seven_day", reading);
  }
  return [...found.values()];
}

// Only the Claude reader can set this key, because it is not exported. So no other agent's adapter,
// and no text an agent writes, can put numbers about the allowance into the app.
const ALLOWANCE = Symbol("allowance");
type Carrier = AgentEvent & { [ALLOWANCE]?: WindowReading[] };

// The readings travel with the events, so a reader wrapped around the Claude reader passes them on.
// The type is not one an agent may log: whoever forgets to take it out, cleanEvents drops it.
function carrier(readings: WindowReading[]): Carrier {
  return { type: "allowance_seen" as AgentEvent["type"], payload: {}, [ALLOWANCE]: readings };
}

// Takes the readings out of what a reader returned. The rest are the agent's events.
export function splitAllowance(found: Carrier[]): { events: AgentEvent[]; readings: WindowReading[] } {
  /* eslint-disable security/detect-object-injection -- the key is our own symbol */
  return {
    events: found.filter((event) => event[ALLOWANCE] === undefined),
    readings: found.flatMap((event) => event[ALLOWANCE] ?? []),
  };
  /* eslint-enable security/detect-object-injection */
}

export function toLogEvents(event: ClaudeEvent, ctx: Ctx): NewEvent[] {
  return cleanEvents(readClaudeEvent(event), ctx);
}

// What the agent says it started with, from the stream's system/init event:
// `tools` lists its tools and `mcp_servers` the MCP servers it loaded.
// Missing or odd fields become null, so a caller can treat "unknown" as "not safe".
// `refusal`: why the run does not count, from another AI than Claude (run-reader.ts).
export type InitInfo = { tools: string[] | null; mcpServers: number | null; refusal?: string };

export function readInit(event: ClaudeEvent | null | undefined): InitInfo | null {
  if (!isObject(event) || event.type !== "system" || event.subtype !== "init") return null;
  const tools = event.tools;
  const servers = event.mcp_servers;
  return {
    tools: Array.isArray(tools) && tools.every((t) => typeof t === "string") ? [...tools] : null,
    mcpServers: Array.isArray(servers) ? servers.length : null,
  };
}

// Follows one Claude run (lead, builder or reviewer).
export function createClaudeReader(): OutputReader & { init: () => InitInfo | null } {
  const keeper = createEventKeeper();
  return {
    read(event) {
      keeper.add(event);
      const readings = readAllowanceEvent(event);
      return readings.length > 0 ? [carrier(readings)] : readClaudeEvent(event);
    },
    outcome() {
      const { sessionId, resultText, isError } = summarize(keeper.events());
      return { sessionId, resultText, isError: isError === true };
    },
    init: () => readInit(keeper.events().find((e) => e.type === "system")),
  };
}
