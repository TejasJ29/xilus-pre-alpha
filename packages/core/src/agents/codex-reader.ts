// Reads what `codex app-server` prints during a run: answers to the app, and one JSON object for everything
// that happens. The content is untrusted, so every field is checked and anything unknown is skipped, except
// where it could mean that Codex did something by itself: then the work is refused.
import { FILE_TOOLS } from "../runner/file-tools.ts";
import type { AgentEvent, LimitsCheck, LimitsReader } from "./adapter.ts";
import {
  permissionIn,
  callName,
  checkThread,
  idOf,
  isElsewhere,
  mustNotHave,
  OTHER_CONVERSATION,
  THREAD_ANSWER,
  TURN_ANSWER,
  wordOf,
  wrongNews,
} from "./codex-proof.ts";
import { hideAccount } from "./hide-account.ts";

const OUR_TOOLS: ReadonlySet<string> = new Set(FILE_TOOLS.map(({ name }) => name));

// All that a builder's conversation is made of. Commands, web searches, other agents, pictures and tools of
// other programs have types of their own.
const ITEMS: ReadonlySet<string> = new Set([
  "userMessage",
  "agentMessage",
  "reasoning",
  "dynamicToolCall",
  "contextCompaction",
]);
// The same as the AI service sends it. "message" and "reasoning" are words; the calls are looked at one by one.
const RAW_ITEMS: ReadonlySet<string> = new Set(["message", "agent_message", "reasoning"]);
const RAW_CALLS: ReadonlySet<string> = new Set(["function_call", "custom_tool_call"]);
const RAW_RESULTS: ReadonlySet<string> = new Set(["function_call_output", "custom_tool_call_output"]);

// News of programs that Codex started, by itself or for the AI. "item/commandExecution/outputDelta" counts too.
const OF_PROGRAMS = /^(?:item\/)?(hook|mcpServer|command|commandExecution|process|fileChange|mcpToolCall)\//;

// How Codex answers when the AI asks for a tool that this run does not have. Any other wording, also a new
// one of Codex, counts as "it ran": then the work is refused, which is the safe side.
const NOT_THERE = /^unsupported (?:custom tool )?call: [\w.:-]{1,100}$/;
// And when it asks for one of ours in a way nobody can read: the app never hears of it.
const NOT_READABLE = /^failed to parse function arguments: /;

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const objectOf = (value: unknown): Json => (isObject(value) ? value : {});
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const textOf = (value: unknown) => (typeof value === "string" ? value : "");
const countOf = (value: unknown) => (typeof value === "number" && value >= 0 ? value : 0);

function parseObject(text: unknown): Json {
  try {
    return objectOf(JSON.parse(textOf(text)));
  } catch {
    return {};
  }
}

// The names in a list of tools, also those in groups.
const namesIn = (tools: unknown, group?: unknown): string[] =>
  listOf(tools).flatMap((tool) => {
    const { type, name, tools: inside } = objectOf(tool);
    return type === "namespace"
      ? namesIn(inside, name)
      : [type === "function" ? callName(group, name) : wordOf(type)];
  });

export function createCodexReader(): LimitsReader {
  let threadId: string | null = null; // set once Codex has shown the limits of this conversation
  let hasBegun = false;
  let lastText: string | null = null;
  let resultText: string | null = null;
  let isError = false;
  let forbidden: string | null = null;
  let usage: Json = {};
  let steps = 0;
  let isOver = false; // it said that it was done
  const askedFor = new Map<string, string>(); // calls of tools this run does not have, until they are refused
  // Calls of our own tools. The app logs them where it does the work (runner/run-agent.ts), so what Codex tells
  // about them is only compared with that.
  const forTheApp = new Set<string>();
  const ofOurs = new Map<string, { tool: string; input: Json }>(); // as the AI service sent them
  const callKey = (callId: unknown, tool: string) => `${textOf(callId)}\n${tool}`;

  const refuse = (reason: string): AgentEvent[] => {
    forbidden ??= reason;
    return [];
  };
  const forbid = (what: string) => refuse(mustNotHave(what));

  function fail(text: string): AgentEvent[] {
    const message = hideAccount(text);
    const isFirst = !isError;
    isError = true;
    resultText = null;
    return isFirst ? [{ type: "error", payload: { kind: "result", message } }] : [];
  }

  // The app counts one usage_recorded for each run, with these names for the tokens. Codex counts what it
  // read from the cache as input too. It names no price.
  function takeUsage(): AgentEvent {
    const { inputTokens, cachedInputTokens, cacheWriteInputTokens, outputTokens } = usage;
    const [cached, written] = [countOf(cachedInputTokens), countOf(cacheWriteInputTokens)];
    const tokens = {
      input_tokens: Math.max(0, countOf(inputTokens) - cached - written),
      output_tokens: countOf(outputTokens),
      cache_read_input_tokens: cached,
      cache_creation_input_tokens: written,
    };
    const counted = steps === 0 ? null : tokens;
    const payload = {
      sessionId: threadId,
      costUsd: null,
      usage: counted,
      durationMs: null,
      numTurns: steps,
      isError,
    };
    return { type: "usage_recorded", payload };
  }

  function readOwnTool(item: Json): AgentEvent[] {
    const tool = callName(item.namespace, item.tool);
    if (!OUR_TOOLS.has(tool)) return forbid(tool);
    if (forTheApp.has(callKey(item.id, tool))) return [];
    if (item.success === true)
      return refuse(`the builder says it did work that this app did not do: ${tool}`);
    const message = listOf(item.contentItems)
      .map((part) => textOf(objectOf(part).text))
      .join("\n");
    return refusedCall({ tool, input: objectOf(item.arguments) }, item.id, message);
  }

  // Codex said no by itself, and the app never heard of it.
  function refusedCall(
    { tool, input }: { tool: string; input: Json },
    id: unknown,
    text: string,
  ): AgentEvent[] {
    const toolUseId = idOf(id);
    return [
      { type: "tool_called", payload: { tool, toolUseId, input } },
      { type: "error", payload: { kind: "tool", toolUseId, message: hideAccount(text) } },
    ];
  }

  function readItem(item: Json, isDone: boolean): AgentEvent[] {
    const type = textOf(item.type);
    if (!ITEMS.has(type)) return forbid(wordOf(type));
    if (!isDone) return [];
    if (type === "dynamicToolCall") {
      lastText = null; // whatever it said before was not the end
      return readOwnTool(item);
    }
    if (type !== "agentMessage" || textOf(item.text).trim() === "") return [];
    lastText = textOf(item.text);
    return [{ type: "agent_message", payload: { text: lastText } }];
  }

  function readRawResult(callId: string, message: string): AgentEvent[] {
    const tool = askedFor.get(callId);
    if (tool !== undefined) {
      if (!NOT_THERE.test(message)) return forbid(tool);
      askedFor.delete(callId);
      return [{ type: "error", payload: { kind: "tool", toolUseId: idOf(callId), message } }];
    }
    const own = ofOurs.get(callId);
    if (own === undefined || forTheApp.has(callKey(callId, own.tool))) return [];
    return NOT_READABLE.test(message) ? refusedCall(own, callId, message) : forbid(own.tool);
  }

  function readRaw(item: Json): AgentEvent[] {
    const type = textOf(item.type);
    // For some models the list of tools goes to the AI service as a part of the conversation.
    if (type === "additional_tools") {
      const other = namesIn(item.tools).find((name) => !OUR_TOOLS.has(name));
      return other === undefined ? [] : forbid(other);
    }
    const callId = textOf(item.call_id);
    if (RAW_CALLS.has(type)) {
      const tool = callName(item.namespace, item.name);
      const input = type === "function_call" ? parseObject(item.arguments) : { input: textOf(item.input) };
      if (type === "function_call" && OUR_TOOLS.has(tool)) {
        ofOurs.set(callId, { tool, input });
        return [];
      }
      askedFor.set(callId, tool);
      return [{ type: "tool_called", payload: { tool, toolUseId: idOf(callId), input } }];
    }
    if (RAW_RESULTS.has(type)) return readRawResult(callId, textOf(item.output));
    return RAW_ITEMS.has(type) || /compaction/.test(type) ? [] : forbid(wordOf(type));
  }

  function endTurn({ status, error }: Json): AgentEvent[] {
    if (status === "completed" && !isError) resultText = lastText;
    const failed =
      status === "completed"
        ? []
        : fail(textOf(objectOf(error).message) || `the answer ended: ${wordOf(status)}`);
    return [takeUsage(), ...failed];
  }

  // An answer to what the app sent. It can hold the user's e-mail address, so nothing of it is logged.
  function readAnswer(line: Json): AgentEvent[] {
    if (line.id === THREAD_ANSWER && checkThread(line.result).kind === "kept") {
      threadId = idOf(objectOf(objectOf(line.result).thread).id);
    }
    if (line.id === TURN_ANSWER && line.error !== undefined) return fail("Codex did not take the task");
    return [];
  }

  function read(line: Json): AgentEvent[] {
    if (line.method === undefined) return readAnswer(line);
    const params = objectOf(line.params);
    const { method } = line;
    const wrong = wrongNews(line);
    if (wrong !== null) return refuse(wrong);
    if (threadId !== null && isElsewhere(line, threadId)) return refuse(OTHER_CONVERSATION);
    if (isOver && /^(?:item|turn|rawResponseItem)\//.test(textOf(method))) {
      return refuse("the builder went on after it had said that it was done");
    }
    if (line.id !== undefined) {
      // Codex asks for something. Only our own tools need an answer of the app.
      if (method !== "item/tool/call") return forbid(permissionIn(method));
      const tool = callName(params.namespace, params.tool);
      if (!OUR_TOOLS.has(tool)) return forbid(tool);
      forTheApp.add(callKey(params.callId, tool));
      lastText = null; // whatever it said before was not the end
      return [];
    }
    switch (method) {
      case "turn/started":
        hasBegun = true;
        return [];
      case "item/started":
        return readItem(objectOf(params.item), false);
      case "item/completed":
        return readItem(objectOf(params.item), true);
      case "rawResponseItem/completed":
        return readRaw(objectOf(params.item));
      case "thread/tokenUsage/updated":
        usage = objectOf(objectOf(params.tokenUsage).total);
        steps++;
        return [];
      case "error": {
        if (params.willRetry === true) return [];
        return fail(textOf(objectOf(params.error).message) || "unknown error");
      }
      case "turn/completed":
        isOver = true;
        return endTurn(objectOf(params.turn));
      default: {
        const program = OF_PROGRAMS.exec(textOf(method))?.[1];
        return program === undefined ? [] : forbid(program);
      }
    }
  }

  // The other half is in codex-proof.ts: Codex gets the task only after it has shown its limits, and the
  // runner does all work with files (runner/file-tools.ts).
  function limits(): LimitsCheck {
    const [open] = askedFor.values();
    const used = forbidden ?? (open === undefined ? null : mustNotHave(open));
    if (used !== null) return { kind: "broken", reason: used };
    return threadId !== null && hasBegun
      ? { kind: "kept" }
      : { kind: "missing", reason: "the builder did not show its limits" };
  }

  return { read, outcome: () => ({ sessionId: threadId, resultText, isError }), limits };
}
