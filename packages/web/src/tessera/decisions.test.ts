import { describe, expect, it } from "vitest";
import {
  csvOf,
  dateAndTimeOf,
  daysOf,
  fileName,
  FILTERS,
  nothingText,
  partsOf,
  placeOf,
  shortened,
  shortReason,
  timeOf,
  withNews,
  withoutName,
  withOlder,
  type Decision,
  type Loaded,
} from "./decisions.ts";

// In the time of the computer that runs the test, as the page does.
const at = (day: number, hour = 12, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString();
const NOW = new Date(2026, 11, 29, 15, 0).getTime();

const decision = (id: number, more: Partial<Decision> = {}): Decision => ({
  ...{ id, at: at(29), who: "lead", what: "The Lead accepted “The menu”", why: "Fine.", about: "step" },
  ...{ step: "The menu", plan: "A shop", taskId: `t${id}`, planId: "p", chatId: "c", steps: [] },
  ...more,
});
const refused = (id: number, more: Partial<Decision> = {}) =>
  decision(id, {
    who: "checks",
    what: "The checks refused “The menu”",
    taskId: "t",
    why: `No ${id}`,
    ...more,
  });

describe("what is loaded", () => {
  const list = (ids: number[], next: number | null, newest: number | null): Loaded => ({
    ...{ decisions: ids.map((id) => decision(id)), next, newest },
  });
  const ids = ({ decisions }: Loaded) => decisions.map(({ id }) => id);

  it("puts news above, and older ones below", () => {
    const news = withNews(list([5, 3], 3, 7), list([9, 8], null, 11));
    expect({ ...news, ids: ids(news) }).toMatchObject({ ids: [9, 8, 5, 3], next: 3, newest: 11 });
    const all = withOlder(news, list([2, 1], null, 2));
    expect({ ...all, ids: ids(all) }).toMatchObject({ ids: [9, 8, 5, 3, 2, 1], next: null, newest: 11 });
  });

  it("stays as it is when nothing came", () => {
    const old = list([5, 3], 3, 7);
    expect(withNews(old, list([], null, null))).toEqual(old);
  });

  it("begins anew when so much came that something would be missing in between", () => {
    expect(withNews(list([5, 3], 3, 7), list([99, 98], 98, 120))).toEqual(list([99, 98], 98, 120));
  });

  it("lets go of the oldest, which can be asked for again", () => {
    expect(shortened(list([5, 4, 3, 2], null, 5), 2)).toEqual(list([5, 4], 4, 5));
    for (const most of [4, 9]) {
      expect(shortened(list([5, 4, 3, 2], null, 5), most)).toEqual(list([5, 4, 3, 2], null, 5));
    }
  });
});

describe("days and rows", () => {
  const names = (...decisions: Decision[]) => daysOf(decisions, NOW).map(({ name }) => name);

  it("names the days as a person does", () => {
    const old = new Date(2025, 0, 6, 9).toISOString();
    expect(
      names(decision(4), decision(3, { at: at(28, 23, 59) }), decision(2, { at: at(21) }), {
        ...decision(1),
        at: old,
      }),
    ).toEqual([
      "Today",
      "Yesterday",
      "Monday 21 December",
      expect.stringMatching(/^Monday,? 6 January 2025$/),
    ]);
    expect(names()).toEqual([]);
  });

  it("does not fail on a time that is none", () => {
    expect(names(decision(1, { at: "" }))).toEqual(["Invalid Date"]);
    expect(timeOf("x")).toBe("");
    expect(dateAndTimeOf("x")).toBe("");
  });

  it("makes one row of what happens over and over, and keeps it when it happens once more", () => {
    const four = [refused(9), refused(8), refused(7), refused(6)];
    const [day] = daysOf(four, NOW);
    expect(day!.rows).toEqual([{ key: "6", all: four }]);
    expect(daysOf([refused(12), ...four], NOW)[0]!.rows).toMatchObject([{ key: "6", all: { length: 5 } }]);
  });

  it("keeps apart what only looks the same", () => {
    const rows = (...decisions: Decision[]) => daysOf(decisions, NOW).flatMap((day) => day.rows).length;
    expect(rows(refused(3), decision(2), refused(1))).toBe(3);
    expect(rows(refused(2), refused(1, { taskId: "other" }))).toBe(2);
    expect(rows(refused(2), refused(1, { planId: "other" }))).toBe(2);
    expect(rows(refused(2), refused(1, { at: at(28) }))).toBe(2); // on two days
    const steps = [{ title: "A", agent: "Codex", why: null }];
    expect(rows(refused(2, { steps }), refused(1))).toBe(2);
  });
});

describe("one row", () => {
  it("lets the name stand out", () => {
    expect(partsOf(decision(1))).toEqual(["The Lead accepted ", "“The menu”", ""]);
    const what = "You approved the plan “A shop” $& now";
    expect(partsOf(decision(1, { what, step: null }))).toEqual([
      ...["You approved the plan ", "“A shop”", " $& now"],
    ]);
    const setting = decision(1, { what: "You made Codex the Lead", step: null, plan: null });
    expect(partsOf(setting)).toEqual(["You made Codex the Lead", "", ""]);
  });

  it("does not say the name of a step again in the window of that step", () => {
    const said = (what: string) => withoutName(decision(1, { what })).what;
    expect(said("The Lead sent “The menu” back")).toBe("The Lead sent it back");
    expect(said("You asked for one more step: “The menu”")).toBe("You asked for one more step: “The menu”");
    expect(withoutName(decision(1, { step: null })).what).toBe("The Lead accepted “The menu”");
  });

  it("cuts a long reason after a whole word, and after two lines", () => {
    expect(shortReason(" Fine.\n")).toEqual({ text: "Fine.", isCut: false });
    expect(shortReason("One\n\n  two")).toEqual({ text: "One\ntwo", isCut: false });
    expect(shortReason("One\ntwo\nthree")).toEqual({ text: "One\ntwo…", isCut: true });
    expect(shortReason("One:\ntwo.\nthree").text).toBe("One:\ntwo…"); // not "two.…"
    const { text, isCut } = shortReason("word ".repeat(100));
    expect({ isCut, isShort: text.length <= 181 }).toEqual({ isCut: true, isShort: true });
    expect(text).toMatch(/^(word )+word…$/);
    expect(shortReason("x".repeat(300)).text).toBe(`${"x".repeat(180)}…`);
  });

  it("knows where it leads", () => {
    const to = (more: Partial<Decision>) => placeOf(decision(1, more));
    expect(to({})).toEqual({ chatId: "c", runId: "p", taskId: "t1" });
    expect(to({ about: "plan", taskId: null })).toEqual({ chatId: "c", runId: "p", taskId: "lead" });
    expect(to({ about: "end", taskId: null, chatId: null })).toEqual({
      ...{ chatId: null, runId: "p", taskId: "final" },
    });
    expect(to({ about: "settings", planId: null })).toBeNull();
    expect(to({ planId: null })).toBeNull();
    expect(to({ taskId: null })).toBeNull();
  });
});

it("has words for every filter that finds nothing", () => {
  for (const { who } of FILTERS) expect(nothingText(who).title).toMatch(/^Nothing /);
});

describe("the file", () => {
  const lines = (...decisions: Decision[]) => csvOf(decisions).split("\r\n");

  it("has one line for each decision, with a mark for Excel in front", () => {
    const [head, first, second, end] = lines(decision(2, { at: at(29, 9, 5) }), refused(1, { why: null }));
    expect(head).toBe('\uFEFF"Date","Time","Who","What","Why","Plan"');
    expect(first).toBe('"2026-12-29","09:05","The Lead","The Lead accepted “The menu”","Fine.","A shop"');
    expect(second).toBe('"2026-12-29","12:00","The checks","The checks refused “The menu”","","A shop"');
    expect(end).toBe("");
  });

  it("says below a plan who got which step", () => {
    const steps = [{ title: "The menu", agent: "Codex", why: "Small." }];
    const plan = decision(1, { what: "The Lead made the plan “A shop” with 1 step", step: null, steps });
    expect(lines(plan)[2]).toBe(
      '"2026-12-29","12:00","The Lead","“The menu” goes to Codex","Small.","A shop"',
    );
  });

  it.each([
    ["=HYPERLINK(1)", "'=HYPERLINK(1)"],
    ["+1", "'+1"],
    ["-1", "'-1"],
    ["@SUM(A1)", "'@SUM(A1)"],
    ["\t=1+1", "' =1+1"],
    ["\r\n=1+1", "' =1+1"],
    ["＝1+1", "'＝1+1"],
    ['say "yes", then\ngo', 'say ""yes"", then go'],
    ["a=1", "a=1"],
    ["ok;=1+1", "ok;'=1+1"],
    ["ok; =1+1;b", "ok; '=1+1;b"],
    ['ok;"=1+1', `ok;""'=1+1`],
  ])("makes a harmless text of %j", (why, cell) => {
    expect(lines(decision(1, { why, plan: why }))[1]).toContain(`,"${cell}","${cell}"`);
  });

  it("has the day in its name", () => {
    expect(fileName(NOW)).toBe("decisions-2026-12-29.csv");
  });
});
