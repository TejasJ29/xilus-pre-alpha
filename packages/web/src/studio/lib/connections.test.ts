import { describe, expect, test } from "vitest";
import {
  chatWords,
  connectList,
  gate,
  readConnections,
  readyAgents,
  safeLink,
  sentence,
  isMoving,
  offersConnect,
  startWords,
  toolLook,
  type Tool,
} from "./connections.ts";

const agent = { id: "claude-sonnet", name: "Claude Sonnet", on: true, available: true, reason: null };
const tool = (changes: Partial<Tool> = {}): Tool => ({
  id: "claude",
  name: "Claude Code",
  maker: "Anthropic",
  state: "ready",
  isSupported: true,
  isInstalled: true,
  isSignedIn: true,
  on: null,
  isHeldOff: false,
  version: "2.1",
  why: null,
  note: null,
  installCommand: "npm install -g x",
  installUrl: "https://example.com/docs",
  signInCommand: null,
  agents: [agent],
  models: null,
  leadModels: [],
  ...changes,
});
const free = { id: "opencode/free", company: "OpenCode", price: { input: 0, output: 0 } };
const models = { offers: [free], agreed: null, ownCompany: "OpenCode", isProving: false };
const openCode = (changes: Partial<Tool> = {}) =>
  tool({ id: "opencode", name: "OpenCode", state: "off", on: false, agents: [], models, ...changes });
const codex = tool({ id: "codex", name: "Codex", state: "coming_later", isSupported: false, agents: [] });
const all = (...tools: Tool[]) => ({
  checkedAt: null,
  isChecking: false,
  isWindows: false,
  tools,
  crew: null,
});

describe("reading the server's answer", () => {
  test("keeps what was agreed", () => {
    const sent = { ...all(tool(), openCode(), codex), checkedAt: "2026-01-01T00:00:00Z", isWindows: true };
    expect(readConnections(JSON.parse(JSON.stringify(sent)))).toEqual(sent);
  });
  test("refuses anything else, and drops what has no id", () => {
    expect(readConnections(null)).toBeNull();
    expect(readConnections({ tools: "x" })).toBeNull();
    expect(readConnections({ tools: [null, { name: "x" }] })?.tools).toEqual([]);
  });
  test("a state it does not know never counts as ready", () => {
    const found = readConnections({ tools: [{ id: "new", state: "super_ready" }] });
    expect(found?.tools[0]).toMatchObject({ name: "new", state: "coming_later", agents: [] });
  });
  test("an agent is only on when the server says true", () => {
    const found = readConnections({ tools: [{ id: "a", agents: [{ id: "b", on: "yes", available: 1 }] }] });
    expect(found?.tools[0]?.agents).toEqual([
      { id: "b", name: "b", on: false, available: false, reason: null },
    ]);
  });
  test("nothing counts as supported, on or priced unless the server says so", () => {
    const sent = { id: "x", state: "ready", on: "yes", isSupported: 1, models: { offers: [{ id: "m" }, 3] } };
    expect(readConnections({ tools: [sent] })?.tools[0]).toMatchObject({
      isSupported: false,
      on: null,
      models: { offers: [{ id: "m", company: "", price: null }], agreed: null, isProving: false },
    });
  });
  test("only web addresses become links", () => {
    expect(safeLink("javascript:alert(1)")).toBeNull();
    expect(safeLink("nonsense")).toBeNull();
    expect(safeLink("https://a.example/")).toBe("https://a.example/");
    const found = readConnections({ tools: [{ id: "a", installUrl: "javascript:alert(1)" }] });
    expect(found?.tools[0]?.installUrl).toBeNull();
  });
  test("asks again while the app looks, or proves the limits of a tool", () => {
    expect(isMoving(all(tool(), openCode()))).toBe(false);
    expect(isMoving({ ...all(tool()), isChecking: true })).toBe(true);
    expect(isMoving(all(openCode({ models: { ...models, isProving: true } })))).toBe(true);
  });
});

describe("how a tool looks", () => {
  const look = (one: Tool) => toolLook(one, all());
  test("only a ready tool stands in the light", () => {
    expect(look(tool()).presence).toBe("lit");
    expect(look(tool({ state: "checking" }))).toMatchObject({ presence: "looking", status: "Looking" });
    expect(look(tool({ state: "not_found" })).presence).toBe("gone");
    for (const state of ["off", "needs_sign_in", "coming_later", "cannot_start"] as const) {
      expect(look(tool({ state })).presence).toBe("dim");
    }
    const proving = openCode({ models: { ...models, isProving: true } });
    expect(look(proving)).toMatchObject({ presence: "looking", status: "Being checked" });
  });
  test("the lamp is only for what the user has to do", () => {
    expect(look(tool({ state: "not_found" }))).toMatchObject({ status: "Not installed", tone: "you" });
    expect(look(openCode({ state: "not_found" }))).toMatchObject({ status: "Not installed", tone: "plain" });
    expect(look(codex)).toMatchObject({ status: "Not supported yet", tone: "plain" });
  });
});

describe("what the start window says", () => {
  const words = (one: Tool) => startWords(one, all());
  test("who can build, and which model", () => {
    const off = { ...agent, id: "claude-opus", name: "Claude Opus", on: false, available: false };
    const claude = words(tool({ agents: [agent, off] }));
    expect(claude.text).toContain("The Lead, the reviewer and the chat work with it");
    expect(claude).toMatchObject({ workers: ["Claude Sonnet"], guide: null });
    const ready = openCode({ state: "ready", on: true, models: { ...models, agreed: free.id } });
    expect(words(ready)).toMatchObject({ workers: [free.id], presence: "lit" });
  });
  test("the steps, with a command to copy, for the tool nothing works without", () => {
    const commands = (one: Tool) => words(one).guide?.steps.flatMap(({ command }) => command ?? []);
    expect(commands(tool({ state: "not_found" }))).toEqual(["npm install -g x"]);
    expect(commands(tool({ state: "needs_sign_in", signInCommand: "claude auth login" }))).toEqual([
      "claude auth login",
    ]);
  });
  test("ready, but nobody knows whether you are signed in: it says so and offers the steps", () => {
    const unsure = words(tool({ why: "It could not be checked.", signInCommand: "claude auth login" }));
    expect(unsure.text).toMatch(/^It could not be checked\. The Lead/);
    expect(unsure.guide).toMatchObject({ isOptional: true });
  });
  test("nobody is asked to install or switch on what is not needed", () => {
    expect(words(openCode({ state: "not_found" }))).toMatchObject({ guide: null });
    expect(words(openCode({ state: "not_found" })).text).toContain("You do not need it");
    expect(words(openCode()).text).toContain("stays off until you switch it on");
    expect(words(openCode({ models: { ...models, agreed: free.id } })).text).toBe("You switched it off.");
    expect(words(codex)).toMatchObject({ guide: null, workers: [] });
    const signedOut = words(openCode({ state: "needs_sign_in", on: true, signInCommand: "do it" }));
    expect(signedOut).toMatchObject({
      guide: null,
      text: expect.stringMatching(/in the settings, under AI tools/),
    });
  });
  test("kept off by the app's setting: it names the setting", () => {
    expect(words(tool({ state: "off", isHeldOff: true })).text).toContain("ACR_AGENTS_OFF");
    expect(words(openCode({ isHeldOff: true })).text).toContain("ACR_AGENTS_OFF");
  });
});

describe("with a Lead that was chosen", () => {
  const member = (id: string, isChosen = true) => ({ tool: id, model: "m", name: id, isChosen });
  const crew = (lead: string, isChosen = true) => ({
    ...{ lead: member(lead, isChosen), reviewer: member(lead, false), chat: member(lead, false) },
  });
  const gone = tool({ state: "not_found", isInstalled: false, agents: [] });
  const leads = openCode({
    ...{ id: "codex", name: "Codex", state: "ready", on: true, models: { ...models, agreed: "gpt-5.5" } },
    agents: [{ ...agent, id: "codex", name: "Codex" }],
  });
  const view = (who: ReturnType<typeof crew>, ...tools: Tool[]) => ({ ...all(...tools), crew: who });

  test("Codex alone is enough, and nobody asks for Claude", () => {
    const found = view(crew("codex"), gone, leads);
    expect(gate(found)).toMatchObject({ open: true });
    expect(offersConnect(found, true)).toBe(false);
    expect(connectList(found)).toMatchObject({ needed: { id: "codex" }, extras: [{ id: "claude" }] });
    expect(startWords(gone, found)).toMatchObject({ tone: "plain", guide: null });
    const words = startWords(leads, found);
    expect(words.text).toMatch(/^The Lead, the reviewer and the chat work with it/);
    expect(words.workers).toEqual(["Codex (gpt-5.5)"]);
  });
  test("nobody chose and the usual one cannot work: choose who leads", () => {
    const found = view(crew("claude", false), gone, leads);
    expect(gate(found)).toMatchObject({ open: false, isYours: true });
    expect(gate(found).text).toMatch(/^Choose who leads/);
    expect(connectList(found).needed).toBeNull();
    expect(gate(view(crew("claude", false), tool(), leads)).open).toBe(true);
  });
  test("the one that was chosen cannot work: it says why, and that another will do", () => {
    const text = (change: Partial<Tool>) => {
      const result = gate(view(crew("codex"), tool(), { ...leads, ...change }));
      expect(result).toMatchObject({ open: false, isYours: true });
      return result.text;
    };
    expect(text({ on: false, state: "off" })).toMatch(/switched off.*another Lead/);
    expect(text({ on: false, state: "off", isSignedIn: false })).toMatch(/Sign in to Codex/);
    expect(text({ state: "not_found" })).toMatch(/Install Codex.*another Lead/);
    expect(text({ on: false, isHeldOff: true })).toContain("ACR_AGENTS_OFF");
    const looking = { ...view(crew("codex"), { ...leads, on: false }), isChecking: true };
    expect(gate(looking).isYours).toBe(false);
  });
  test("reads who leads, and takes half an answer for none", () => {
    const leadModels = [{ id: "a", name: "A", isAgreed: 1 }, { id: "b", isAgreed: true }, 3];
    const found = readConnections({ tools: [{ id: "codex", leadModels }], crew: crew("codex") });
    expect(found?.crew).toEqual(crew("codex"));
    expect(found?.tools[0]?.leadModels).toEqual([
      { id: "a", name: "A", isAgreed: false },
      { id: "b", name: "b", isAgreed: true },
    ]);
    expect(readConnections({ tools: [], crew: { lead: member("codex") } })?.crew).toBeNull();
    expect(readConnections({ tools: [{ id: "x" }] })).toMatchObject({
      crew: null,
      tools: [{ leadModels: [] }],
    });
  });
});

test("short reasons become sentences", () => {
  expect(sentence(" it is not installed ")).toBe("It is not installed.");
  expect(sentence("Really?")).toBe("Really?");
  expect(sentence("")).toBe("");
});

describe("passing the start window", () => {
  test("one agent that is on and works is enough", () => {
    const found = all(tool(), codex);
    expect(readyAgents(found)).toHaveLength(1);
    expect(gate(found)).toEqual({ open: true, isYours: false, text: "1 agent can work for you." });
  });
  test("otherwise it says what is missing", () => {
    const off = { ...agent, on: false, available: false };
    const text = (...tools: Tool[]) => {
      const result = gate(all(...tools));
      expect(result.open).toBe(false);
      return result.text;
    };
    expect(text(tool({ state: "checking", agents: [] }))).toBe("Still looking.");
    expect(text(tool({ state: "off", agents: [off] }))).toContain("Switch on");
    expect(text(tool({ state: "needs_sign_in", agents: [off] }))).toContain("Sign in to Claude Code");
    expect(text(tool({ state: "cannot_start", agents: [] }))).toContain("has to start");
    expect(text(tool({ state: "not_found", agents: [] }))).toContain("Install Claude Code");
    expect(text(tool({ state: "off", isHeldOff: true, agents: [off] }))).toContain("ACR_AGENTS_OFF");
    expect(text()).toContain("does not know any");
  });
  test("another tool that is ready does not help without the one the Lead works with", () => {
    const ready = openCode({ state: "ready", on: true, agents: [{ ...agent, id: "opencode" }] });
    expect(gate(all(tool({ state: "not_found", agents: [] }), ready))).toMatchObject({ open: false });
    expect(gate(all(tool({ state: "needs_sign_in" }), ready))).toMatchObject({ open: false, isYours: true });
    // Its own agents may all be held off: the Lead still works.
    expect(gate(all(tool({ state: "off", isHeldOff: true, agents: [] }), ready)).open).toBe(true);
  });
  test("while it is looking there is nothing for the user to do", () => {
    expect(gate(null)).toEqual({ open: false, isYours: false, text: "" });
    expect(gate(all(tool({ state: "checking", agents: [] }))).isYours).toBe(false);
    expect(gate(all(tool({ state: "not_found", agents: [] }))).isYours).toBe(true);
  });
  test("an agent that is on but cannot work does not count", () => {
    expect(gate(all(tool({ agents: [{ ...agent, available: false }] }))).open).toBe(false);
  });
});

test("the server's reasons name this page's buttons and the user's own time", () => {
  const failed = "the reviewer found problems; check again, or merge plan/1-a into main yourself with git";
  expect(sentence(`${failed} and then check again, or drop the plan`)).toBe("The reviewer found problems.");
  expect(
    sentence(
      "a.ts differs; merge plan/1-a into main yourself with git and then check again, or drop the plan",
    ),
  ).toBe("A.ts differs. Merge plan/1-a into main yourself with git and check again, or give up this work.");
  expect(sentence("it is locked; press Try again to build it anew")).toBe(
    "It is locked; press Start this step over to build it anew.",
  );
  expect(sentence("the user stopped the checks")).toBe("You stopped the checks.");
  expect(sentence("the project has changes that are not committed: a.md; commit or stash them first")).toBe(
    "The project has changes that are not committed: a.md. Save them with git first (a commit), then try again.",
  );
  expect(sentence("paused until 2026-12-23 21:00 UTC")).not.toContain("UTC");
});

test("a card in the chat names the buttons of this page", () => {
  expect(chatWords("Press Fix these problems. Look at the result shows it.")).toBe(
    "Press Fix these problems. Look at it shows it.",
  );
  expect(chatWords("the Lead did not finish cleanly")).toBe("The Lead did not finish cleanly.");
  expect(chatWords("Waits. Press Try again")).toBe("Waits. Press Try again.");
});

describe("the window to connect an AI", () => {
  const usableCodex = openCode({ id: "codex", name: "Codex" });
  test("puts the needed tool apart, Codex before the others, and leaves out what gets no work", () => {
    const later = tool({ id: "gemini", isSupported: false, on: null });
    const { needed, extras } = connectList(all(later, openCode(), usableCodex, tool()));
    expect(needed?.id).toBe("claude");
    expect(extras.map(({ id }) => id)).toEqual(["codex", "opencode"]);
  });
  test("opens once for everybody", () => {
    expect(offersConnect(all(tool()), false)).toBe(true);
    expect(offersConnect(all(tool()), true)).toBe(false);
  });
  test("opens again when the needed tool is missing or signed out, not for another one", () => {
    expect(offersConnect(all(tool({ state: "not_found" })), true)).toBe(true);
    expect(offersConnect(all(tool({ state: "needs_sign_in" })), true)).toBe(true);
    expect(offersConnect(all(tool(), openCode({ state: "not_found" })), true)).toBe(false);
  });
  test("waits until the app has looked", () => {
    expect(offersConnect(null, false)).toBe(false);
    expect(offersConnect({ ...all(tool({ state: "not_found" })), isChecking: true }, false)).toBe(false);
  });
});
