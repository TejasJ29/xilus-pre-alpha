import { describe, expect, test } from "vitest";
// @ts-expect-error: a plain JavaScript drawing file
import { agentsHtml } from "./agents-at-once-view.js";
import {
  agentChoices,
  agentsText,
  settingFrom,
  slotsText,
  upToText,
  workingText,
  type AgentsAtOnce,
} from "./agents-at-once.ts";

const view = (change: Partial<AgentsAtOnce> = {}): AgentsAtOnce => ({
  ...{ setting: "auto", now: 4, why: "memory", working: 1, fits: 4, most: 8 },
  ...change,
});

describe("what the page says", () => {
  test.each([
    [{}, "4 at once: your computer has memory for 4."],
    [{ why: "free_memory", now: 2 }, "2 at once: other programs use the rest of your computer's memory now."],
    [{ why: "processor" }, "4 at once: your computer's processor can keep up with 4."],
    [{ why: "allowance" }, "4 at once, so that your Claude allowance lasts longer."],
    [
      { why: "allowance_unknown", now: 2 },
      "2 at once, until a Claude agent has reported how much of your Claude allowance is used.",
    ],
    [{ why: "most", now: 8 }, "8 at once, the most this app allows."],
    [{ why: "toString" }, "4 at once."],
    [{ setting: 3, why: "chosen", now: 3 }, "3 at once, because you chose that."],
    [
      { setting: 6, why: "chosen", now: 6 },
      "6 at once, because you chose that. Your computer is big enough for about 4, so it can get slow.",
    ],
    [
      { setting: 1, why: "chosen", now: 1, working: 3 },
      "1 at once, because you chose that. 3 still work, and nobody is stopped.",
    ],
  ])("%j", (change, text) => {
    expect(agentsText(view(change))).toBe(text);
  });

  test("a pause comes first", () => {
    expect(agentsText(view(), true)).toBe(
      "No Claude agent starts now: your Claude allowance is running low.",
    );
  });

  test("the small texts, also before anything is loaded", () => {
    expect([slotsText(view()), slotsText(null)]).toEqual(["1/4", "–"]);
    expect([view(), view({ now: 1 }), null].map(upToText)).toEqual([
      "Up to 4 agents at once",
      "One agent at a time",
      "Several agents at once",
    ]);
  });
});

test("who works right now", () => {
  expect(workingText(view({ working: 0 }))).toBe("Nobody is working right now.");
  expect(workingText(view({ working: 1 }))).toBe(
    "1 agent is working right now, and there is room for 3 more.",
  );
  expect(workingText(view({ working: 6 }))).toBe("6 agents are working right now.");
  expect(workingText(view({ working: 2 }), true)).toBe("2 agents are working right now.");
});

describe("the setting", () => {
  test("offers Automatic and every number the server allows", () => {
    expect(agentChoices(view({ most: 3 })).map(([value]) => value)).toEqual(["auto", "1", "2", "3"]);
    expect([settingFrom("auto"), settingFrom("5")]).toEqual(["auto", 5]);
  });

  test("shows the choice and the reason, as text", () => {
    const html = agentsHtml(view({ setting: 5, why: "<b>" }), false) as string;
    expect(html).toContain('<option value="5" selected>5</option>');
    expect(html.match(/selected/g)).toHaveLength(1);
    expect(agentsHtml(view(), false)).toContain('<option value="auto" selected>Automatic</option>');
    expect(agentsHtml(null, false)).toBe("");
  });
});
