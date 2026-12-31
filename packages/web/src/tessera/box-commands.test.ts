import { describe, expect, test } from "vitest";
import { commandAt, commandsFor, findCommands, isPlanWish, type BoxState } from "./box-commands.ts";

const state = (change: Partial<BoxState> = {}): BoxState => ({
  ...{ place: "home", isPlanMode: false, isAnswering: false, canPickTeam: true, hasTalk: false },
  ...{ previewOf: null, ...change },
});
const names = (change: Partial<BoxState> = {}) => commandsFor(state(change)).map(({ name }) => name);
const actionOf = (name: string, change: Partial<BoxState> = {}) =>
  commandsFor(state(change)).find((command) => command.name === name)?.action;
const EVERYWHERE = ["canvas", "office", "decisions", "settings", "connect", "keys"];

describe("which commands there are", () => {
  test("only what works at that place", () => {
    expect(names()).toEqual(["plan", "model", "files", "team", "talk", ...EVERYWHERE]);
    expect(names({ canPickTeam: false })).not.toContain("team");
    expect(names({ place: "lead" })).toEqual(["plan", "model", "files", "new", "talk", ...EVERYWHERE]);
    // The plain chat plans nothing, and there is only a new one once this one has begun.
    expect(names({ place: "talk" })).toEqual(["model", "files", "new", ...EVERYWHERE]);
    expect(names({ place: "talk", hasTalk: true })).toContain("talk");
  });

  test("each presses the button of its own place", () => {
    expect([actionOf("plan"), actionOf("plan", { place: "lead" })]).toEqual([
      "home-plan-mode",
      "chat-plan-mode",
    ]);
    expect(actionOf("talk")).toBe("home-talk"); // takes along what is typed
    expect(actionOf("talk", { place: "lead" })).toBe("talk-new");
    expect(actionOf("stop", { place: "lead", isAnswering: true })).toBe("chat-stop");
    expect(actionOf("stop", { place: "talk", isAnswering: true })).toBe("talk-stop");
  });

  test("stop only while an answer runs, preview only of finished work, and plan mode can be left again", () => {
    expect(names({ place: "lead" })).not.toContain("stop");
    expect(names({ place: "lead" })).not.toContain("preview");
    const preview = commandsFor(state({ place: "lead", previewOf: "p1" })).find((c) => c.name === "preview");
    expect(preview).toMatchObject({ action: "open-preview", id: "p1" });
    const texts = [false, true].map((isPlanMode) => commandsFor(state({ isPlanMode }))[0]!.text);
    expect(texts).toEqual(["Plan first, build nothing yet", "Leave plan mode"]);
  });
});

describe("what is typed", () => {
  test("counts as a command only at the very beginning, and only as one word", () => {
    expect(commandAt("/", 1)).toBe("");
    expect(commandAt("/plan", 5)).toBe("plan");
    expect(commandAt("/plan", 3)).toBe("pl");
    expect(commandAt("/plan a page", 5)).toBe("plan");
    for (const text of ["", "plan", " /plan", "a /plan", "/plan ", "/plan a page", "/a\n"]) {
      expect(commandAt(text, text.length)).toBeNull();
    }
    expect(commandAt("/plan", 0)).toBeNull();
  });

  const found = (typed: string, change?: Partial<BoxState>) =>
    findCommands(commandsFor(state(change)), typed).map(({ name }) => name);
  test("finds the names that begin with it, and then those people know under another word", () => {
    expect(found("")).toEqual(names());
    expect(found("PL")).toEqual(["plan"]);
    expect(found("s")).toEqual(["settings"]);
    expect(found("s", { place: "lead", isAnswering: true })).toEqual(["stop", "settings"]);
    expect(found("clear", { place: "lead" })).toEqual(["new"]);
    expect(found("help")).toEqual(["keys"]);
    expect(found("co")).toEqual(["connect", "settings"]);
  });

  test("finds nothing for what is no command, so it is sent like any other text", () => {
    for (const typed of ["home/user/shop", "etc", "plans", "?", "1"]) expect(found(typed)).toEqual([]);
  });

  test("a space right behind /plan says that the message itself is for plan mode", () => {
    expect(isPlanWish("/plan ", 6)).toBe(true);
    expect(isPlanWish("/Plan a page", 6)).toBe(true);
    for (const text of ["/plan", "/plans ", "a /plan ", "/plan a", "/new "]) {
      expect(isPlanWish(text, text.length)).toBe(false);
    }
  });
});
