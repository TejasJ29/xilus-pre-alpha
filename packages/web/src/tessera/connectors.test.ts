import { describe, expect, test } from "vitest";
// @ts-expect-error: a plain JavaScript drawing file
import { connectFootHtml, connectHtml, connectorsHtml } from "./connectors-view.js";
import {
  cardOf,
  crewRows,
  leadText,
  modelGroups,
  needsQuestion,
  pickOf,
  priceText,
  problemText,
  questionFor,
  type ConnectorsView,
  type Crew,
  type ModelOffer,
  type Tool,
} from "./connectors.ts";

const agent = (id: string, on = true, reason: string | null = null) => ({
  ...{ id, name: `Claude ${id}`, on, reason },
  available: on && reason === null,
});
const claude = (change: Partial<Tool> = {}): Tool => ({
  ...{ id: "claude", name: "Claude Code", maker: "Anthropic", state: "ready", version: "2.1.0", why: null },
  ...{ isSupported: true, isInstalled: true, isSignedIn: true, on: null, isHeldOff: false, note: null },
  ...{ installCommand: null, installUrl: null, signInCommand: null, models: null, leadModels: [] },
  agents: [agent("opus"), agent("haiku")],
  ...change,
});
const free: ModelOffer = { id: "opencode/b-free", company: "opencode", price: { input: 0, output: 0 } };
const paid: ModelOffer = { id: "maker/good", company: "maker", price: { input: 3, output: 15 } };
const odd: ModelOffer = { id: "maker/bad", company: "maker", price: null };
const models = (change: Partial<NonNullable<Tool["models"]>> = {}) => ({
  ...{ offers: [paid, free, odd], agreed: null, ownCompany: "opencode", isProving: false },
  ...change,
});
const opencode = (change: Partial<Tool> = {}): Tool =>
  claude({
    ...{ id: "opencode", name: "OpenCode", maker: "OpenCode", state: "off", on: false, models: models() },
    agents: [{ id: "opencode", name: "OpenCode", on: false, available: false, reason: "it is switched off" }],
    ...change,
  });
const codex = (change: Partial<Tool> = {}): Tool => {
  const offers = [{ id: "gpt-5.5", company: "OpenAI", price: null }];
  const has = models({ offers, ownCompany: "" });
  return opencode({ ...{ id: "codex", name: "Codex", maker: "OpenAI", models: has }, ...change });
};
const missing: Partial<Tool> = {
  ...{ state: "not_found", isInstalled: false, isSignedIn: null, version: null },
  ...{ installCommand: "install it", installUrl: "https://example.com/how" },
};
const card = (tool: Tool, isWindows = true) => cardOf(tool, { isWindows });
const fact = (tool: Tool, label: string) => card(tool).facts.find((f) => f.label === label)?.value;

describe("a card", () => {
  test("a tool that works says so, and that the Lead always uses it", () => {
    const shown = card(claude());
    expect(shown.badge).toEqual({ text: "Ready", tone: "good" });
    expect(shown.facts.map(({ value }) => value)).toEqual(["Yes, version 2.1.0", "Yes", "Yes"]);
    expect(shown.text).toMatch(
      /^The Lead, the reviewer and the chat work with Claude Code, also with a model/,
    );
    expect([shown.guide, shown.toolSwitch]).toEqual([null, null]);
    expect(shown.agents.map(({ isLocked }) => isLocked)).toEqual([false, false]);
  });

  test("the last agent that is on cannot be switched off, and says why", () => {
    const [opus, haiku] = card(
      claude({ agents: [agent("opus", false, "it is switched off"), agent("haiku")] }),
    ).agents;
    expect(opus).toMatchObject({ on: false, isLocked: false, hint: null });
    expect(haiku).toMatchObject({ on: true, isLocked: true, hint: expect.stringMatching(/has to stay on/) });
  });

  test("not installed: steps with the command, for the right computer", () => {
    const { guide, badge } = card(claude(missing));
    expect(badge.text).toBe("Not installed");
    expect(guide).toMatchObject({
      title: "Install Claude Code",
      isOptional: false,
      link: "https://example.com/how",
    });
    expect(guide!.steps[0]!.text).toBe("Open PowerShell.");
    expect(guide!.steps[1]!.command).toBe("install it");
    expect(guide!.steps.at(-1)!.text).toMatch(/start the app from a new window/);
    expect(card(claude(missing), false).guide!.steps[0]!.text).toBe("Open a terminal.");
    expect(card(claude({ ...missing, installCommand: null })).guide!.steps[0]!.text).toMatch(/maker's page/);
    expect(fact(claude(missing), "Signed in")).toBe("Not installed");
  });

  test("not signed in, and when the app cannot tell", () => {
    const signIn = { signInCommand: "claude auth login" };
    const no = claude({ ...signIn, state: "needs_sign_in", isSignedIn: false });
    expect(card(no).guide).toMatchObject({ title: "Sign in to Claude Code", isOptional: false });
    expect(card(no).guide!.steps[1]!.command).toBe("claude auth login");
    expect(fact(no, "Signed in")).toBe("No");
    const unknown = claude({ ...signIn, isSignedIn: null, why: "It could not be checked." });
    expect(card(unknown).guide!.isOptional).toBe(true);
    expect(fact(unknown, "Signed in")).toBe("Cannot tell");
    expect(card(unknown).text).toMatch(/^It could not be checked\./);
  });

  test("a tool the app cannot use has no switch, and its steps are not needed", () => {
    for (const state of ["coming_later", "not_found", "cannot_start"] as const) {
      const codex = claude({ ...missing, name: "Codex", state, isSupported: false, agents: [] });
      const shown = card(codex);
      expect(shown.badge.text).toBe("Not supported yet");
      expect([shown.toolSwitch, shown.agents]).toEqual([null, []]);
      expect(shown.text).toMatch(/cannot give it work yet/);
      if (shown.guide) expect(shown.guide.isOptional).toBe(true);
      expect(fact(codex, "Signed in")).toBe("Not checked");
    }
  });

  test("the setting is stronger than the switches", () => {
    const held = { state: "off", isHeldOff: true, isInstalled: null } as const;
    const off = agent("opus", false, "the ACR_AGENTS_OFF setting keeps it switched off");
    const shown = card(claude({ ...held, agents: [off] }));
    expect(shown.text).toMatch(/ACR_AGENTS_OFF.*The Lead, the reviewer and the chat still use it/);
    expect(shown.agents[0]).toMatchObject({ isLocked: true, hint: expect.stringMatching(/setting/) });
    expect(card(opencode(held)).toolSwitch).toEqual({ on: false, isLocked: true });
  });

  test("one switch for a tool with one agent; without models it cannot go on, but always off", () => {
    expect(card(opencode())).toMatchObject({
      agents: [],
      toolSwitch: { on: false, isLocked: false },
      model: null,
    });
    const none = models({ offers: [], agreed: "maker/good" });
    expect(card(opencode({ models: none })).toolSwitch).toEqual({ on: false, isLocked: true });
    const on = opencode({ state: "ready", on: true, models: none });
    expect(card(on)).toMatchObject({ toolSwitch: { on: true, isLocked: false }, model: "maker/good" });
    const gone = opencode({ ...missing, on: true });
    expect(card(gone)).toMatchObject({ toolSwitch: { on: true, isLocked: false }, canChangeModel: false });
    expect(card(opencode({ models: models({ isProving: true }) })).badge.text).toBe("Being checked...");
  });
});

describe("Codex", () => {
  const signedOut: Partial<Tool> = {
    ...{ isSignedIn: false, signInCommand: "do it", models: models({ offers: [], ownCompany: "" }) },
  };

  test("first asks for a sign-in that belongs to this app, and cannot be switched on before", () => {
    const { text, guide, toolSwitch } = card(codex(signedOut));
    expect(text).toMatch(/not signed in to Codex for this app\. Sign in with the steps below/);
    expect(guide).toMatchObject({ title: "Sign in to Codex", isOptional: false });
    expect(guide!.steps[0]!.text).toMatch(/for this app only/);
    expect(guide!.steps[1]!.command).toBe("do it");
    expect(toolSwitch).toEqual({ on: false, isLocked: true });
    // It was on, and the sign-in is gone.
    expect(card(codex({ ...signedOut, state: "needs_sign_in", on: true })).guide?.isOptional).toBe(false);
  });

  test("then it can be switched on, and says for which work", () => {
    expect(card(codex())).toMatchObject({ guide: null, toolSwitch: { on: false, isLocked: false } });
    expect(card(codex({ state: "ready", on: true })).text).toMatch(/prefers it for screens/);
  });

  test("the question says who sees the code, who pays, and what is not known", () => {
    const { points, canAgree } = questionFor(codex(), "gpt-5.5");
    expect(points[0]).toMatch(/Codex sends the files it works on to "OpenAI", the company behind this model/);
    expect(points[1]).toMatch(/pretend AI/);
    expect(points[2]).toMatch(/ChatGPT plan, or costs money.*no prices.*only watch Claude/);
    expect(points[3]).toMatch(/may not have all/);
    expect(canAgree).toBe(true);
    expect(questionFor(codex(), "").canAgree).toBe(false);
  });
});

describe("the question before a tool of another company is switched on", () => {
  test("names the company, that it is hardly tested, and the price", () => {
    const { points, canAgree, title } = questionFor(opencode(), "maker/good");
    expect(title).toBe("Switch on OpenCode?");
    expect(points).toHaveLength(3);
    expect(points[0]).toMatch(/see your project's code.*"maker"/);
    expect(points[1]).toMatch(/pretend AI/);
    expect(points[2]).toMatch(/\$3 in, \$15 out.*only watch Claude/);
    expect(canAgree).toBe(true);
  });

  test("free, without a price, and no model yet", () => {
    expect(questionFor(opencode(), free.id).points[2]).toMatch(/as free.*may keep/);
    expect(questionFor(opencode(), odd.id).points[2]).toMatch(/no price/);
    expect(questionFor(opencode(), "").canAgree).toBe(false);
    expect(questionFor(opencode(), "maker/gone").canAgree).toBe(false);
  });

  test("another model while it is on, but not the same one again", () => {
    const on = opencode({ on: true, state: "ready", models: models({ agreed: "maker/good" }) });
    expect(questionFor(on, "maker/good").canAgree).toBe(false);
    expect(questionFor(on, free.id)).toMatchObject({ canAgree: true, button: "OK, use this model" });
  });

  test("is only asked without a yes that still counts", () => {
    expect(needsQuestion(opencode())).toBe(true);
    expect(needsQuestion(opencode({ models: models({ agreed: "maker/good" }) }))).toBe(false);
    expect(needsQuestion(opencode({ models: models({ agreed: "maker/gone" }) }))).toBe(true);
    expect(needsQuestion(claude())).toBe(false);
  });

  test("models in groups, free ones first", () => {
    const groups = modelGroups(models());
    expect(groups.map(({ title }) => title)).toEqual(["Free", "maker"]);
    expect(groups[1]!.models.map(({ id }) => id)).toEqual(["maker/bad", "maker/good"]);
    expect([free, paid, odd].map(({ price }) => priceText(price))).toEqual([
      "free",
      "$3 in, $15 out",
      "price not known",
    ]);
    expect(priceText({ input: 0.075, output: 0.3 })).toBe("$0.075 in, $0.3 out");
  });
});

test("a problem is a whole sentence", () => {
  expect(problemText({ status: 409, error: "it did not work" })).toBe("It did not work.");
  expect(problemText({ status: 0, error: "x" })).toMatch(/No answer/);
});

describe("the page", () => {
  const page = (tool: Tool, change: object = {}) => {
    const view: ConnectorsView = {
      checkedAt: "x",
      isChecking: false,
      isWindows: true,
      tools: [tool],
      crew: null,
    };
    const rest = { isLooking: false, loadProblem: null, asking: null, copied: null };
    const sets = { sending: new Set(), problems: new Map(), opened: new Set() };
    return connectorsHtml({ view, ...rest, ...sets, ...change }) as string;
  };

  test("shows what comes from programs as text", () => {
    const evil = `<img src=x onerror="1">`;
    const offers = [{ id: evil, company: evil, price: null }];
    const tool = opencode({
      version: evil,
      why: evil,
      note: evil,
      models: models({ offers, agreed: evil }),
      on: true,
    });
    const html = page(tool, {
      asking: { id: "opencode", picked: evil },
      problems: new Map([["opencode", evil]]),
    });
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  test("never has a place to type a key", () => {
    for (const tool of [claude(missing), claude({ state: "needs_sign_in" }), opencode()]) {
      expect(page(tool, { asking: { id: "opencode", picked: "" } })).not.toMatch(/<input|<textarea/);
    }
  });

  test("before the first answer, and when there is none", () => {
    expect(page(claude(), { view: null })).toContain("Looking for your AI tools");
    expect(page(claude(), { view: null, loadProblem: "No answer." })).toContain("Try again");
  });
});

describe("the window to connect an AI", () => {
  const state = (...tools: Tool[]) => ({
    ...{
      view: { checkedAt: null, isChecking: false, isWindows: false, tools, crew: null },
      loadProblem: null,
    },
    ...{ isLooking: false, asking: null, sending: new Set(), problems: new Map() },
    ...{ copied: null, opened: new Set() },
  });
  test("shows the needed tool first, then Codex, and nothing that gets no work", () => {
    const later = claude({ id: "gemini", name: "Gemini", isSupported: false });
    const html: string = connectHtml(state(later, opencode(), codex(), claude()));
    const names = [...html.matchAll(/<section aria-label="([^"]+)"/g)].map((found) => found[1]);
    expect(names).toEqual(["Claude Code", "Codex", "OpenCode"]);
    expect(html).toContain('data-action="connector-tool" data-id="codex"');
  });
  test("gives the command to copy, and says when nothing works yet", () => {
    const signedOut = claude({
      state: "needs_sign_in",
      isSignedIn: false,
      signInCommand: "claude auth login",
    });
    expect(connectHtml(state(signedOut))).toContain('data-command="claude auth login"');
    expect(connectFootHtml(state(signedOut))).toContain("Not now");
    expect(connectFootHtml(state(claude()))).toContain("Start building");
  });
  test("what is here has a tick, and what is missing a button for the next step", () => {
    const pick = (tool: Tool) => {
      const { isOn, isLocked, setup } = pickOf(tool, { isWindows: false });
      return [isOn, isLocked, setup];
    };
    expect(pick(claude())).toEqual([null, true, null]);
    expect(pick(codex())).toEqual([false, false, null]);
    expect(pick(codex(missing))).toEqual([false, true, "Install"]);
    expect(pick(codex({ isSignedIn: false }))).toEqual([false, true, "Sign in"]);
    expect(pick(codex({ state: "cannot_start" }))).toEqual([false, true, "Fix"]);
    // Who is signed out later can still take it off.
    expect(pick(codex({ on: true, state: "needs_sign_in", isSignedIn: false }))).toEqual([
      true,
      false,
      "Sign in",
    ]);
    expect(pick(codex({ isHeldOff: true }))).toEqual([false, true, null]);
    expect(pick(codex({ state: "checking" }))[2]).toBeNull();
  });
  test("each Claude agent has a tick, and the last one stays", () => {
    const html: string = connectHtml(state(claude({ agents: [agent("opus"), agent("haiku", false)] })));
    const ticks = [
      ...html.matchAll(/role="checkbox" aria-checked="(\w+)"[^>]*data-id="(\w+)"\s+(disabled)?/g),
    ];
    expect(ticks.map((found) => found.slice(1))).toEqual([
      ["true", "opus", "disabled"],
      ["false", "haiku", undefined],
    ]);
    expect(html).toContain("The last one that is on");
  });
  test("the steps for an extra tool stay folded until its button is pressed", () => {
    const folded = state(claude(), codex(missing));
    expect(connectHtml(folded)).not.toContain('data-command="install it"');
    expect(connectHtml({ ...folded, opened: new Set(["codex"]) })).toContain('data-command="install it"');
  });
  test("shows names from programs as text", () => {
    const html: string = connectHtml(state(claude({ name: "<img src=x>" })));
    expect(html).not.toContain("<img");
  });
});

describe("who leads", () => {
  const claudeModels = ["opus", "sonnet"].map((id) => ({ id, name: `Claude ${id}`, isAgreed: true }));
  const leader = claude({ leadModels: claudeModels });
  const other = (change: Partial<Tool> = {}) =>
    codex({ leadModels: [{ id: "gpt-5.5", name: "gpt-5.5", isAgreed: false }], ...change });
  const crewOf = (tool: string, model: string, isChosen = true): Crew => {
    const one = { tool, model, name: `${tool} ${model}`, isChosen };
    return { lead: one, reviewer: { ...one, isChosen: false }, chat: { ...one, isChosen: false } };
  };
  const state = (crew: Crew, tools: Tool[], change: object = {}) => ({
    ...{ view: { checkedAt: null, isChecking: false, isWindows: false, tools, crew }, loadProblem: null },
    ...{ isLooking: false, asking: null, sending: new Set(), problems: new Map() },
    ...{ copied: null, opened: new Set() },
    ...change,
  });
  const radios = (html: string) =>
    [...html.matchAll(/role="radio" aria-checked="(\w+)"[^>]*data-id="([^"]+)" data-model="([^"]+)"/g)].map(
      (found) => found.slice(1),
    );
  const asking = { id: "codex", picked: "gpt-5.5", role: "lead" };

  test("the window asks only that, and only offers who can lead", () => {
    const html: string = connectHtml(state(crewOf("claude", "opus", false), [opencode(), leader, other()]));
    expect(html).toContain("Who leads?");
    expect(html).toContain("Until you do, claude opus leads");
    expect(radios(html)).toEqual([
      ["false", "claude", "opus"],
      ["false", "claude", "sonnet"],
      ["false", "codex", "gpt-5.5"],
    ]);
    expect(html).not.toContain("OpenCode");
    expect(html).not.toMatch(/role="checkbox"|connector-agree/);
    expect(html).toMatch(/later in Settings, under Connectors/);
    expect(radios(connectHtml(state(crewOf("claude", "sonnet"), [leader])))[1]![0]).toBe("true");
  });

  test("with only Codex, it comes first and nothing says that Claude is needed", () => {
    const gone = claude({ ...missing, leadModels: claudeModels });
    const html: string = connectHtml(state(crewOf("claude", "opus", false), [gone, other()]));
    const names = [...html.matchAll(/<section aria-label="([^"]+)"/g)].map((found) => found[1]);
    expect(names).toEqual(["Codex", "Claude Code"]);
    expect(html).toMatch(/One AI is enough/);
    expect(html).not.toMatch(/[Nn]eeded|needs it|[Nn]othing works without/);
    expect(radios(html)).toHaveLength(1);
    expect(html).not.toContain('data-command="install it"');
    const foot: string = connectFootHtml(state(crewOf("claude", "opus", false), [gone, other()]));
    expect(foot).toContain("Choose who leads");
  });

  test("not signed in: a button for the steps, and no models", () => {
    const out = other({ isSignedIn: false, signInCommand: "codex login", leadModels: [] });
    const folded = state(crewOf("claude", "opus", false), [out]);
    expect(connectHtml(folded)).toContain('aria-label="Sign in: Codex"');
    expect(connectHtml({ ...folded, opened: new Set(["codex"]) })).toContain('data-command="codex login"');
  });

  test("a model without a yes is asked about first, in the place where it was chosen", () => {
    const html: string = connectHtml(state(crewOf("claude", "opus"), [leader, other()], { asking }));
    expect(html).toContain("Let Codex lead?");
    expect(html).not.toContain('id="connector-model"');
    expect(radios(html).filter(([isOn]) => isOn === "true")).toEqual([["true", "codex", "gpt-5.5"]]);
    const { points, canAgree } = questionFor(other(), "gpt-5.5", "lead");
    expect(points[0]).toMatch(/project's code.*plans.*reviews and chats.*"OpenAI".*building too/);
    expect(points.slice(1)).toEqual(questionFor(other(), "gpt-5.5").points.slice(1));
    expect(canAgree).toBe(true);
    expect(questionFor(other({ on: true }), "gpt-5.5", "lead").points[0]).not.toContain("building too");
    expect(questionFor(other(), "gpt-5.5", "reviewer").title).toBe("Let Codex review?");
    expect(questionFor(other(), "gpt-5.5", "chat").points[0]).toMatch(/What you write/);
  });

  test("a Lead whose tool is switched off is not lit, so that a press switches it on", () => {
    const off = other({ on: false });
    const view = state(crewOf("codex", "gpt-5.5"), [leader, off]).view;
    expect(radios(connectHtml(state(view.crew, view.tools))).every(([isOn]) => isOn === "false")).toBe(true);
    expect(leadText(view)).toMatch(/cannot lead now: Codex is switched off/);
    expect(cardOf(off, view).text).toMatch(/The Lead, the reviewer and the chat cannot work until/);
  });

  test("with a Codex Lead, all of Claude's agents may be off", () => {
    const one = claude({ agents: [agent("opus")] });
    const withCodex = { isWindows: false, crew: crewOf("codex", "gpt-5.5") };
    expect(cardOf(one, withCodex).agents[0]).toMatchObject({ isLocked: false, hint: null });
    expect(cardOf(one, withCodex).text).not.toContain("Lead");
    expect(cardOf(one, { isWindows: false, crew: crewOf("claude", "opus") }).agents[0]!.isLocked).toBe(true);
  });

  test("the settings have a list for each job, and only the Lead cannot follow", () => {
    const crew = crewOf("claude", "opus");
    crew.reviewer = { tool: "codex", model: "gpt-5.5", name: "Codex", isChosen: true };
    const html: string = connectorsHtml(state(crew, [leader, other({ on: true, state: "ready" })]));
    expect(html.match(/<select id="connector-crew-/g)).toHaveLength(3);
    expect(html.match(/Same as the Lead/g)).toHaveLength(2);
    expect(html).toContain('<option value="claude:opus" selected');
    expect(html).toContain('<option value="codex:gpt-5.5" selected');
    expect(html).toContain('data-action="connector-agent"');
    const asked: string = connectorsHtml(
      state(crew, [leader, other()], { asking: { ...asking, role: "chat" } }),
    );
    expect(asked.match(/Let Codex answer the chat\?/g)).toHaveLength(2); // its name and its title
    expect(asked).not.toContain('id="connector-model"');
  });

  test("a model that is gone stays named, and says that it cannot work", () => {
    const signedOut = other({ leadModels: [], isSignedIn: false, on: true });
    const crew = crewOf("codex", "old");
    expect(crewRows({ crew, tools: [signedOut] })[0]!.problem).toBe("you are not signed in to Codex");
    expect(connectorsHtml(state(crew, [signedOut]))).toMatch(
      /value="codex:old" selected disabled>codex old<.*It cannot work now/s,
    );
  });

  test("shows names from programs as text", () => {
    const evil = `"><img src=x>`;
    const bad = other({ name: evil, maker: evil, leadModels: [{ id: evil, name: evil, isAgreed: false }] });
    const crew = crewOf("codex", evil);
    for (const draw of [connectHtml, connectorsHtml]) {
      const html: string = draw(state(crew, [bad], { asking: { ...asking, picked: evil } }));
      expect(html).not.toContain("<img");
    }
  });
});
