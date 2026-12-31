import { describe, expect, test } from "vitest";
import { OLD_LINK_TEXT } from "../token.ts";
import {
  connectionNote,
  focusKey,
  notAskedText,
  pickedUpText,
  refusalText,
  replyWarning,
} from "./page-logic.ts";

describe("what a successful reply still has to say", () => {
  test.each([null, {}, { leftover: [] }, { folderLeftBehind: false, maybeInMain: false }])(
    "nothing for %j",
    (data) => expect(replyWarning(data)).toBeNull(),
  );

  test("why the work has to wait", () => {
    expect(replyWarning({ queued: true, waitsFor: "the allowance is low" })).toBe(
      "Waits: the allowance is low",
    );
  });

  test("a new try that waits for a free place, because its card does not change yet", () => {
    expect(replyWarning({ queued: true })).toMatch(/as soon as another agent has finished/);
    expect(replyWarning({ queued: false })).toBeNull();
    expect(replyWarning({ started: ["a"], queued: ["b"] })).toBeNull(); // the Start of a plan
  });

  test("files that are still there, a few by name", () => {
    const text = replyWarning({ leftover: ["a", "b", "c", "d", "e"] });
    expect(text).toContain("a, b, c and 2 more.");
  });

  test("a folder that stayed, and a plan that may be in main", () => {
    expect(replyWarning({ folderLeftBehind: true })).toContain("work folder");
    expect(replyWarning({ maybeInMain: true })).toContain("main branch");
  });
});

describe("why a question did not reach the Lead", () => {
  test("it is still answering", () => {
    const text = notAskedText({ status: 409, error: "the chat is still answering" });
    expect(text).toBe("Not sent: the Lead is still answering. Press Ask the Lead again in a moment.");
  });
  test("anything else in the server's words, or that there was no answer", () => {
    expect(notAskedText({ status: 409, error: "too much is used" })).toBe("Not sent: too much is used");
    expect(notAskedText({ status: 0, error: "x" })).toMatch(/^No answer\. It may still have worked/);
  });
});

describe("the name of a control", () => {
  const el = (dataset: Record<string, string>, id = "", label: string | null = null) => ({
    id,
    tagName: "BUTTON",
    dataset,
    getAttribute: () => label,
  });

  test("is the same for the button drawn anew, whatever the order or a waiting style", () => {
    expect(focusKey(el({ action: "task-action", op: "stop" }))).toBe(
      focusKey(el({ op: "stop", style: "width:1px", action: "task-action" })),
    );
  });

  test("tells different buttons apart", () => {
    const stop = focusKey(el({ action: "task-action", op: "stop" }));
    expect(stop).not.toBe(focusKey(el({ action: "task-action", op: "cancel" })));
    expect(focusKey(el({}, "", "Zoom in"))).not.toBe(focusKey(el({}, "", "Zoom out")));
  });

  test("is the id where there is one", () => {
    expect(focusKey(el({ action: "x" }, "panel-note"))).toBe("#panel-note");
  });
});

test("no answer at all is not the same as a refusal", () => {
  expect(refusalText({ status: 409, error: "main changed" })).toBe("main changed");
  expect(refusalText({ status: 0, error: "Could not reach the app." })).toBe(
    "No answer. It may still have worked. Look at the current state before you try again.",
  );
});

describe("a page that hears nothing from the app any more", () => {
  test("says that what it shows may be old", () => {
    expect(connectionNote("reconnecting", true)).toMatch(/does not answer.*may be out of date/);
    expect(connectionNote("rejected", true)).toContain(OLD_LINK_TEXT);
    expect(connectionNote("rejected", true)).toMatch(/out of date/);
  });

  test("says nothing while all is well, or for a short gap", () => {
    expect(connectionNote("connected", false)).toBeNull();
    expect(connectionNote("connected", true)).toBeNull();
    expect(connectionNote("reconnecting", false)).toBeNull();
  });
});

describe("what a start of the app picked up", () => {
  test("is one short line", () => {
    expect(pickedUpText({ steps: 2, checks: 0, plans: 0, answers: 1 })).toBe(
      "Picked up where you left off: 2 steps and 1 chat answer.",
    );
    expect(pickedUpText({ steps: 0, checks: 1, plans: 1, answers: 1 })).toBe(
      "Picked up where you left off: 1 check, 1 plan and 1 chat answer.",
    );
  });

  test("says nothing when there was nothing", () => {
    expect(pickedUpText(null)).toBeNull();
    expect(pickedUpText({ steps: 0, checks: 0, plans: 0, answers: 0, held: 1 })).toBeNull();
  });
});
