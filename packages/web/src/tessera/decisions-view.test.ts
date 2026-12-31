import { describe, expect, test, vi } from "vitest";
import { daysOf, type Decision, type Row } from "./decisions.ts";
// @ts-expect-error: a plain JavaScript drawing file
import { createDecisions, insideHtml } from "./decisions-view.js";

const BAD = `<img src=x onerror="alert('1')">`;
const decision = (change: Partial<Decision> = {}): Decision => ({
  ...{ id: 7, at: "2026-12-29T10:00:00.000Z", who: "lead", about: "step", why: null, steps: [] },
  ...{ what: "The Lead accepted “The menu page”", step: "The menu page", plan: "A menu", chatId: null },
  ...{ taskId: "task-1", planId: "plan-1" },
  ...change,
});
const rowOf = (...all: Decision[]): Row => daysOf(all)[0]!.rows[0]!;
const html = (row: Row, isOpen = true, isLink = true): string => insideHtml(row, { isOpen, isLink });
const tags = (text: string) => [...text.matchAll(/<([a-z][a-z0-9]*)/g)].map(([, name]) => name);

describe("a line of the decisions", () => {
  test("words of an agent never become a part of the page", () => {
    const steps = [{ title: BAD, agent: BAD, why: BAD }];
    const hostile = { what: `The Lead made the plan “${BAD}”`, step: null, plan: BAD, why: BAD, steps };
    for (const isOpen of [true, false]) {
      const drawn = html(rowOf(decision({ ...hostile, about: "plan" })), isOpen);
      expect(tags(drawn)).not.toContain("img");
      expect(drawn).not.toContain('"alert');
      expect(drawn).toContain("&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt;");
    }
    const several = rowOf(decision({ id: 9, why: BAD }), decision({ id: 8, why: "Fine." }));
    expect(tags(html(several))).not.toContain("img");
    expect(tags(html(rowOf(decision({ plan: BAD }))))).not.toContain("img"); // it stands in the title
  });

  test("leads to its step, unless there is nothing to go to", () => {
    expect(html(rowOf(decision()))).toContain('data-action="decision-go" data-id="7"');
    const settings = decision({ about: "settings", step: null, plan: null, taskId: null, planId: null });
    expect(html(rowOf(settings))).not.toContain("decision-go");
    expect(html(rowOf(decision()), true, false)).not.toContain("decision-go"); // in the window about it
  });

  test("a long reason is short at first, and nobody's missing reason is made up", () => {
    const long = rowOf(decision({ why: "One.\nTwo.\nThree." }));
    expect(html(long, false)).not.toContain("Three.");
    expect(html(long, false)).toContain(">More</button>");
    expect(html(long, true)).toContain("Three.");
    expect(html(rowOf(decision()), false)).not.toContain("decision-why");
    const several = rowOf(decision({ id: 9, why: "It is wrong." }), decision({ id: 8 }));
    expect(html(several, false)).toContain("“The menu page”</b> 2 times");
    expect(html(several, true)).toContain("No reason was saved");
  });

  test("a sign that this page does not know yet does no harm", () => {
    expect(html(rowOf(decision({ who: "somebody" as Decision["who"] })))).toContain("The Lead accepted");
  });
});

describe("the window about one step", () => {
  const setUp = (...replies: unknown[]) => {
    const get = vi.fn<(path: string) => Promise<unknown>>(async () => replies.shift());
    let panel: Record<string, unknown> | null = null;
    const redrawWindow = vi.fn();
    const decisions = createDecisions({
      api: { get },
      redraw: () => undefined,
      goTo: () => undefined,
      openWindow: (next: Record<string, unknown>) => (panel = next),
      redrawWindow,
      current: () => panel,
    });
    const open = async () => {
      decisions.actions.get("open-decisions")({ dataset: { taskId: "task-1", title: BAD } });
      await vi.waitFor(() => expect(redrawWindow).toHaveBeenCalled());
      return decisions.windowOf(panel) as { title: string; body: string };
    };
    return { get, open };
  };
  const page = (decisions: Decision[], next: number | null = null) => ({
    ok: true,
    data: { decisions, next, newest: 9 },
  });

  test("asks only about this step, and goes on when a page of the server had nothing", async () => {
    const { get, open } = setUp(page([], 5), page([decision({ id: 3, why: "It has every dish." })]));
    const { title, body } = await open();
    const asked = get.mock.calls.map(([path]) => Object.fromEntries(new URL(path, "http://x").searchParams));
    expect(asked).toEqual([
      { limit: "100", task: "task-1" },
      { limit: "100", task: "task-1", before: "5" },
    ]);
    expect(title).toBe(`Decisions about “${BAD}”`); // the frame of the window escapes it
    expect(body).toContain("The Lead accepted it");
    expect(body).toContain("It has every dish.");
  });

  test("says when there is nothing, and when it could not be loaded", async () => {
    expect((await setUp(page([])).open()).body).toContain("Nothing was decided about this step yet.");
    const lost = { ok: false, status: 0, error: `Could not reach the app. ${BAD}` };
    const { body } = await setUp(lost).open();
    expect(body).toContain("Could not reach the app.");
    expect(tags(body)).not.toContain("img");
  });
});
