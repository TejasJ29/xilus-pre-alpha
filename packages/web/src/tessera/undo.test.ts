import { describe, expect, test } from "vitest";
// @ts-expect-error: a plain JavaScript drawing file
import { undoPanel } from "./undo-panel.js";
import { undoRequest, undoScreen, type UndoView } from "./undo.ts";

const view = (state: UndoView["state"], change: Partial<UndoView> = {}): UndoView => ({
  ...{ state, candidate: "c1", reason: null, findings: null },
  ...change,
});
const ops = (state: UndoView["state"], ticked: string | null = null) =>
  undoScreen(view(state), "main", ticked).buttons.map((b) => b.op);
const ALL = ["undo-check", "undo-stop", "undo", "undo-anyway"];
const STATES: UndoView["state"][] = [
  "not_possible",
  "needs_check",
  "checking",
  "waiting_for_ok",
  "checks_failed",
  "undone",
];
const button = (op: string, label: string, _main: boolean, off: boolean) =>
  `<button data-op="${op}" ${off ? "disabled" : ""}>${label}</button>`;

describe("the undo window", () => {
  test.each([
    ["needs_check", ["undo-check"], "Take this plan out of main? The app first runs"],
    ["checking", ["undo-stop"], "are running without this plan"],
    ["waiting_for_ok", ["undo"], "The checks passed. Your files go back"],
    ["checks_failed", ["undo-check", "undo-anyway"], "checks FAIL without this plan"],
    ["not_possible", [], "cannot undo this plan"],
    ["undone", [], "was taken out of main"],
  ] as const)("%s", (state, buttons, words) => {
    expect(ops(state)).toEqual(buttons);
    expect(undoScreen(view(state), "main", null).text).toContain(words);
  });

  test("shows the server's reason", () => {
    const screen = undoScreen(view("not_possible", { reason: "by hand" }), "main", null);
    expect(screen.warning).toBe("by hand");
  });

  test("after failed checks: a red step, an empty box, and Keep the plan", () => {
    const failed = view("checks_failed", { findings: "1 test failed" });
    const before = undoScreen(failed, "main", null);
    expect(before).toMatchObject({ isDanger: true, findings: "1 test failed", close: "Keep the plan" });
    expect(before.tick).toEqual({ label: "I understand that the checks fail", isOn: false });
    expect(before.buttons.find((b) => b.op === "undo-anyway")?.off).toBe(true);
    const after = undoScreen(failed, "main", "c1");
    expect(after.buttons.find((b) => b.op === "undo-anyway")?.off).toBe(false);
  });

  test("a tick made for an older check does not count", () => {
    expect(undoScreen(view("checks_failed", { candidate: "c2" }), "main", "c1").tick?.isOn).toBe(false);
    expect(undoRequest("undo-anyway", view("checks_failed", { candidate: "c2" }), "c1")).toBeNull();
  });

  test("despiteFailure comes only from the ticked failure step", () => {
    const sent = STATES.flatMap((state) =>
      ALL.flatMap((op) =>
        [null, "c1"].flatMap((ticked) => {
          const request = undoRequest(op, view(state), ticked);
          return request?.body?.despiteFailure === undefined ? [] : [[state, op, ticked]];
        }),
      ),
    );
    expect(sent).toEqual([["checks_failed", "undo-anyway", "c1"]]);
  });

  test("sends the candidate on screen", () => {
    expect(undoRequest("undo", view("waiting_for_ok", { candidate: "abc" }), null)).toEqual({
      path: "/undo",
      body: { candidate: "abc" },
    });
    expect(undoRequest("undo-anyway", view("checks_failed"), "c1")).toEqual({
      path: "/undo",
      body: { candidate: "c1", despiteFailure: true },
    });
    expect(undoRequest("undo", view("checks_failed"), "c1")).toBeNull();
    expect(undoRequest("undo", view("waiting_for_ok", { candidate: null }), null)).toBeNull();
    expect(undoRequest("undo-check", view("needs_check"), null)).toEqual({ path: "/undo/check" });
    expect(undoRequest("undo-stop", view("checking"), null)).toEqual({ path: "/undo/stop-check" });
  });

  test("escapes the server's text and leftover file names", () => {
    const odd = "<img src=x>";
    const shown = view("checks_failed", { reason: odd, findings: odd });
    expect(undoPanel({ shown, branch: odd, ticked: null, done: null }, button).body).not.toContain("<img");
    const done = undoPanel({ done: { branch: odd, leftover: [odd, "a b.txt"] } }, button);
    expect(done.body).not.toContain("<img");
    expect(done.body).toContain("&lt;img src=x&gt;");
    expect(done.body).toContain("a b.txt");
  });

  test("names every leftover file", () => {
    const leftover = ["1", "2", "3", "4", "5"].map((n) => `old-${n}.txt`);
    const { body } = undoPanel({ done: { branch: "main", leftover } }, button);
    for (const file of leftover) expect(body).toContain(file);
  });
});
