import { describe, expect, test } from "vitest";
import type { AppEvent } from "../events.ts";
import {
  agentTone,
  clipboardJson,
  clipboardText,
  connectionPill,
  counterTone,
  eventTone,
  livePill,
  matchesFilter,
  planPill,
  prettyJson,
  safeText,
  shortcutLabel,
} from "./helpers.ts";

// Builds a character from its code point, so this file holds no hidden characters itself.
const c = (...cps: number[]) => String.fromCodePoint(...cps);
const RLO = c(0x202e); // right-to-left override, the classic "Trojan Source" character

const ev = (over: Partial<AppEvent> = {}): AppEvent => ({
  id: 1,
  timestamp: "2026-01-01T00:00:00.000Z",
  agentId: null,
  taskId: null,
  type: "tool_called",
  payload: {},
  ...over,
});

describe("safeText", () => {
  test("makes bidi controls visible", () => {
    expect(safeText(`a${RLO}b`, 100)).toBe("a⟨U+202E⟩b");
    expect(safeText(`${c(0x2066)}x${c(0x2069)}`, 100)).toBe("⟨U+2066⟩x⟨U+2069⟩");
    expect(safeText(c(0x202a, 0x202b, 0x202c, 0x202d), 100)).toBe("⟨U+202A⟩⟨U+202B⟩⟨U+202C⟩⟨U+202D⟩");
  });

  test("makes zero-width characters visible", () => {
    expect(safeText(`a${c(0x200b)}b${c(0x200f)}c`, 100)).toBe("a⟨U+200B⟩b⟨U+200F⟩c");
    expect(safeText(`${c(0xfeff)}x${c(0x061c)}`, 100)).toBe("⟨U+FEFF⟩x⟨U+061C⟩");
  });

  test("makes C0 and C1 controls visible but keeps newline and tab", () => {
    expect(safeText(`a${c(0x00)}b${c(0x1b)}c`, 100)).toBe("a⟨U+0000⟩b⟨U+001B⟩c");
    expect(safeText(`x${c(0x85)}y${c(0x9b)}z${c(0x7f)}`, 100)).toBe("x⟨U+0085⟩y⟨U+009B⟩z⟨U+007F⟩");
    expect(safeText("line1\nline2\tend", 100)).toBe("line1\nline2\tend");
  });

  test("turns CRLF into a newline but marks a lone CR", () => {
    expect(safeText("a\r\nb", 100)).toBe("a\nb");
    expect(safeText("a\rb", 100)).toBe("a⟨U+000D⟩b");
  });

  test("leaves ordinary text alone", () => {
    expect(safeText("Hello, wörld — ok", 100)).toBe("Hello, wörld — ok");
  });

  test("cuts by code points and adds an ellipsis", () => {
    expect(safeText("abcdef", 4)).toBe("abc…");
    expect(Array.from(safeText("a".repeat(50), 10))).toHaveLength(10);
    expect(safeText("abcd", 4)).toBe("abcd");
    expect(safeText("abc", 0)).toBe("");
  });

  test("never splits an emoji", () => {
    const smile = c(0x1f600);
    const out = safeText(smile.repeat(5), 3);
    expect(out).toBe(`${smile}${smile}…`);
    // A split emoji would leave a lone surrogate half behind.
    const loneHalves = Array.from(out).filter((ch) => {
      const cp = ch.codePointAt(0) ?? 0;
      return cp >= 0xd800 && cp <= 0xdfff;
    });
    expect(loneHalves).toEqual([]);
  });

  test("a marker counts as one code point when cutting", () => {
    expect(safeText(RLO.repeat(3), 2)).toBe("⟨U+202E⟩…");
  });
});

describe("JSON helpers", () => {
  test("prettyJson shows indented, safe JSON", () => {
    expect(prettyJson({ a: `x${RLO}y` })).toBe('{\n  "a": "x⟨U+202E⟩y"\n}');
  });

  test("prettyJson is capped at 20 000 code points", () => {
    expect(Array.from(prettyJson({ a: "b".repeat(30_000) }))).toHaveLength(20_000);
  });

  test("clipboardJson escapes hidden characters and stays valid JSON", () => {
    const value = { a: `x${RLO}y${c(0x200b)}`, n: 1 };
    const text = clipboardJson(value);
    expect(text).toContain("\\u202e");
    expect(text).not.toContain(RLO);
    expect(JSON.parse(text)).toEqual(value);
  });

  test("clipboardText keeps everything but shows hidden characters", () => {
    expect(clipboardText(`npm test${RLO}${"x".repeat(500)}`)).toBe(`npm test⟨U+202E⟩${"x".repeat(500)}`);
  });
});

describe("eventTone", () => {
  test("maps event types to colour groups", () => {
    expect(eventTone("plan_proposed", {})).toBe("emerald");
    expect(eventTone("merged", {})).toBe("emerald");
    expect(eventTone("plan_merged", {})).toBe("emerald");
    expect(eventTone("review_result", { passed: true })).toBe("emerald");
    expect(eventTone("review_result", { passed: false })).toBe("zinc");
    const bad = ["plan_failed", "error", "rejected", "task_blocked", "security_finding"];
    for (const type of [...bad, "plan_check_failed", "plan_merge_failed"]) {
      expect(eventTone(type, {})).toBe("rose");
    }
    expect(eventTone("user_prompt", {})).toBe("violet");
    expect(eventTone("agent_message", {})).toBe("sky");
    expect(eventTone("tool_called", {})).toBe("zinc");
    expect(eventTone("file_changed", {})).toBe("zinc");
    expect(eventTone("usage_recorded", {})).toBe("faint");
    expect(eventTone("plan_dropped", {})).toBe("zinc");
    expect(eventTone("something_new", {})).toBe("zinc");
  });
});

describe("agentTone and pills", () => {
  test("agent families get their colours", () => {
    expect(agentTone("opus")).toBe("violet");
    expect(agentTone("sonnet-builder")).toBe("sky");
    expect(agentTone("Haiku")).toBe("emerald");
    expect(agentTone("reviewer")).toBe("zinc");
  });

  test("plan status pills", () => {
    expect(planPill("planning")).toEqual({ tone: "sky", label: "Planning", pulse: true });
    expect(planPill("proposed").tone).toBe("emerald");
    expect(planPill("failed").tone).toBe("rose");
    expect(planPill(`odd${RLO}`).label).toBe("odd⟨U+202E⟩");
  });

  test("connection pills", () => {
    expect(connectionPill(false, "connected").tone).toBe("rose");
    expect(connectionPill(true, "connected")).toEqual({ tone: "emerald", label: "Connected", pulse: false });
    expect(connectionPill(true, "reconnecting").tone).toBe("amber");
    expect(connectionPill(true, "rejected").tone).toBe("rose");
    expect(livePill(true, "connected")).toEqual({ tone: "emerald", label: "Live", pulse: true });
    expect(livePill(true, "reconnecting").tone).toBe("amber");
    expect(livePill(false, "connected").tone).toBe("rose");
  });
});

describe("matchesFilter", () => {
  const event = ev({ type: "agent_message", agentId: "Sonnet-1", taskId: "t12" });

  test("an empty or blank query matches everything", () => {
    expect(matchesFilter(event, "")).toBe(true);
    expect(matchesFilter(event, "   ")).toBe(true);
  });

  test("matches type, agent or task, case-insensitively", () => {
    expect(matchesFilter(event, "MESSAGE")).toBe(true);
    expect(matchesFilter(event, "sonnet")).toBe(true);
    expect(matchesFilter(event, "t12")).toBe(true);
    expect(matchesFilter(event, " t1 ")).toBe(true);
    expect(matchesFilter(event, "haiku")).toBe(false);
  });

  test("does not search the payload, and handles missing agent and task", () => {
    expect(matchesFilter(ev({ payload: { message: "secret" } }), "secret")).toBe(false);
    expect(matchesFilter(ev(), "tool")).toBe(true);
  });
});

describe("shortcutLabel and counterTone", () => {
  test("uses Cmd on Apple platforms and Ctrl elsewhere", () => {
    expect(shortcutLabel("MacIntel")).toBe("⌘ ⏎");
    expect(shortcutLabel("iPhone")).toBe("⌘ ⏎");
    expect(shortcutLabel("Win32")).toBe("Ctrl ⏎");
    expect(shortcutLabel("Linux x86_64")).toBe("Ctrl ⏎");
    expect(shortcutLabel("")).toBe("Ctrl ⏎");
  });

  test("counter turns amber above 3600 and rose at 4000", () => {
    expect(counterTone(0, 4000)).toBeNull();
    expect(counterTone(3600, 4000)).toBeNull();
    expect(counterTone(3601, 4000)).toBe("amber");
    expect(counterTone(3999, 4000)).toBe("amber");
    expect(counterTone(4000, 4000)).toBe("rose");
  });
});

describe("hidden characters on screen", () => {
  const tag = String.fromCodePoint(0xe0041);

  test("are shown as marks: the same list that tasks are checked with", () => {
    expect(safeText(`a${tag}b\u3164c\ufe01d\u2800`, 100)).toBe("a⟨U+E0041⟩b⟨U+3164⟩c⟨U+FE01⟩d⟨U+2800⟩");
    expect(safeText("ok \u2764\ufe0f\n\tnext", 100)).toBe("ok \u2764\ufe0f\n\tnext");
  });

  test("copied JSON shows them as escapes and still holds the same data", () => {
    const value = { goal: `a${tag}\u202eb` };
    const copied = clipboardJson(value);
    expect(copied).toContain("\\udb40\\udc41\\u202e");
    expect(JSON.parse(copied)).toEqual(value);
  });
});
