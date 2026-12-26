// What the Connectors page says about each AI tool, in words for the user. No page in here, so it can be
// tested and used by more than one page. The server decides everything; see core/src/agents/connections.ts.

type Price = { input: number; output: number } | null;
export type ModelOffer = { id: string; company: string; price: Price };
export type Tool = {
  id: string;
  name: string;
  maker: string;
  state: "checking" | "ready" | "off" | "needs_sign_in" | "coming_later" | "cannot_start" | "not_found";
  isSupported: boolean;
  isInstalled: boolean | null;
  isSignedIn: boolean | null;
  on: boolean | null; // null: no switch for the whole tool
  isHeldOff: boolean;
  version: string | null;
  why: string | null;
  note: string | null;
  installCommand: string | null;
  installUrl: string | null;
  signInCommand: string | null;
  agents: { id: string; name: string; on: boolean; available: boolean; reason: string | null }[];
  models: { offers: ModelOffer[]; agreed: string | null; ownCompany: string; isProving: boolean } | null;
};
export type ConnectorsView = {
  checkedAt: string | null;
  isChecking: boolean;
  isWindows: boolean;
  tools: Tool[];
};

export type Tone = "good" | "warn" | "bad" | "quiet";
export type Step = { text: string; command?: string };
export type Guide = { title: string; isOptional: boolean; steps: Step[]; link: string | null };
export type Card = {
  badge: { text: string; tone: Tone };
  facts: { label: string; value: string }[];
  text: string; // what is going on, and what to do next
  note: string | null;
  guide: Guide | null;
  toolSwitch: { on: boolean; isLocked: boolean } | null;
  agents: { id: string; name: string; on: boolean; isLocked: boolean; hint: string | null }[];
  model: string | null; // in use now
  canChangeModel: boolean;
};

export const INTRO =
  "Your AI tools on this computer. The app never installs anything, never signs in for you and never asks for a password or key.";
export const SWITCHES_MEAN =
  "A switch counts for new steps at once. A step that has already begun goes on with Claude, also after a fix. With OpenCode or Codex switched off, nothing new is sent to it: only what is running now may end. Press Stop on a step to end it now.";
const LEAD_USES =
  "The Lead, the chat and the reviewer always work with Claude, also with a model you switch off here. The switches decide who can get new steps, and one of them has to stay on.";

const sentence = (text: string) => {
  const full = text.charAt(0).toUpperCase() + text.slice(1);
  return /[.!?]$/.test(full) ? full : `${full}.`;
};
export const problemText = (reply: { status: number; error: string }) =>
  reply.status === 0
    ? "No answer from the app. Look at the switches before you try again."
    : sentence(reply.error);

const BADGES = {
  checking: ["Looking...", "quiet"],
  ready: ["Ready", "good"],
  off: ["Switched off", "quiet"],
  needs_sign_in: ["Sign in needed", "warn"],
  coming_later: ["Not supported yet", "quiet"],
  cannot_start: ["Does not start", "bad"],
  not_found: ["Not installed", "warn"],
} as const satisfies Record<Tool["state"], readonly [string, Tone]>;

function badgeOf(tool: Tool): Card["badge"] {
  if (tool.state === "checking") return { text: "Looking...", tone: "quiet" };
  if (!tool.isSupported) return { text: "Not supported yet", tone: "quiet" };
  if (tool.models?.isProving) return { text: "Being checked...", tone: "quiet" };
  const [text, tone] = BADGES[tool.state];
  return { text, tone };
}

function factsOf(tool: Tool): Card["facts"] {
  const { isInstalled, isSignedIn, version, isSupported, agents } = tool;
  const looking = tool.state === "checking" ? "Looking..." : "Not checked";
  const installed = isInstalled ? `Yes, ${version ? `version ${version}` : "version not known"}` : "No";
  const signedIn = isSignedIn === null ? "Cannot tell" : isSignedIn ? "Yes" : "No";
  const isUsable = agents.some(({ available }) => available);
  return [
    { label: "Installed", value: isInstalled === null ? looking : installed },
    {
      label: "Signed in",
      value: isInstalled === null || !isSupported ? looking : isInstalled ? signedIn : "Not installed",
    },
    { label: "Gets new steps", value: tool.state === "checking" ? "Looking..." : isUsable ? "Yes" : "No" },
  ];
}

function installGuide(tool: Tool, isWindows: boolean): Guide | null {
  const { installCommand: command, installUrl: link, isSupported, isInstalled } = tool;
  if (command === null && link === null) return null;
  const again = isInstalled ? "Install it again" : `Install ${tool.name}`;
  const scoop = command?.startsWith("scoop ")
    ? " This needs Scoop (scoop.sh). The page below shows other ways."
    : "";
  const steps: Step[] =
    command === null
      ? [{ text: "Follow the steps on the maker's page below." }]
      : [
          { text: `Open ${isWindows ? "PowerShell" : "a terminal"}.` },
          { text: `Copy this command, paste it there and press Enter.${scoop}`, command },
        ];
  steps.push({
    text: "When it is done, close this app and its window, and start the app from a new window. Only then can it find the new program.",
  });
  return {
    title: isSupported ? again : `How to install ${tool.name} anyway`,
    isOptional: !isSupported,
    steps,
    link,
  };
}

// Codex works for one company, and only with a sign-in that belongs to this app. OpenCode has models of its
// own, which work without one.
const isCodex = ({ id }: Pick<Tool, "id">) => id === "codex";
const jobOf = (tool: Tool) => (isCodex(tool) ? "screens, layout and style" : "documentation");

function signInGuide(tool: Tool, isWindows: boolean) {
  const { signInCommand: command, state, name, models, isSignedIn } = tool;
  if (command === null) return null;
  const own = " It signs in for this app only: your own Codex, if you use it, stays as it is.";
  return {
    title: models && !isCodex(tool) ? "Use models of another company" : `Sign in to ${name}`,
    // When the app cannot tell, the user may be signed in already.
    isOptional: state !== "needs_sign_in" && isSignedIn !== false,
    steps: [
      { text: `Open ${isWindows ? "PowerShell" : "a terminal"}.${isCodex(tool) ? own : ""}` },
      { text: "Copy this command, paste it there, press Enter and follow what it asks.", command },
      {
        text: "Come back here and press Check again. Your password or key stays with the tool; never type it in here.",
      },
    ],
    link: null,
  };
}

function textOf(tool: Tool): string {
  const { name, state, models, why } = tool;
  if (state === "checking") return "The app is looking at this tool.";
  if (tool.isHeldOff) {
    const lead = tool.on === null ? " The Lead, the chat and the reviewer still use it." : "";
    return `The ACR_AGENTS_OFF setting keeps ${name} off. Take it out of that setting and restart the app to use the switches here.${lead}`;
  }
  if (!tool.isSupported) {
    const there = tool.isInstalled ? `${name} is on this computer, but` : `${name} is not here, and`;
    return `${there} this app cannot give it work yet. You do not have to do anything.`;
  }
  if (models?.isProving)
    return "The app is looking whether it keeps its limits. This can take up to a minute.";
  if (state === "not_found")
    return `${name} was not found on this computer. Install it with the steps below.`;
  if (state === "cannot_start") return why ?? `${name} is here but does not start.`;
  if (state === "needs_sign_in") return `You are not signed in to ${name}. Sign in with the steps below.`;
  if (models) {
    if (tool.isSignedIn === false) {
      return `You are not signed in to ${name} for this app. Sign in with the steps below; then you can switch it on.`;
    }
    if (models.offers.length === 0) return why ?? "It did not say which models there are.";
    if (state === "ready") {
      return `${name} can get new steps. The Lead prefers it for ${jobOf(tool)}.`;
    }
    return models.agreed === null
      ? `${name} is off until you switch it on. First you see what it means and choose a model.`
      : `You switched ${name} off. It gets no new steps.`;
  }
  if (state === "off") return `All of its agents are off, so nobody can get new steps. Switch one on.`;
  return why ? `${why} ${LEAD_USES}` : LEAD_USES;
}

export function cardOf(tool: Tool, view: Pick<ConnectorsView, "isWindows">): Card {
  const isInstallable = tool.state === "not_found" || tool.state === "cannot_start";
  const guide = isInstallable ? installGuide(tool, view.isWindows) : signInGuide(tool, view.isWindows);
  const { models, isHeldOff, on, state } = tool;
  const isUsable = state === "ready" || state === "off";
  // Off is always possible. On only when there is something to switch on.
  const canGoOn = isUsable && !isHeldOff && (models === null || models.offers.length > 0);
  const onCount = tool.agents.filter((agent) => agent.on).length;
  return {
    badge: badgeOf(tool),
    facts: factsOf(tool),
    text: textOf(tool),
    note: !tool.isSupported || isInstallable || on === false ? tool.note : null,
    guide,
    toolSwitch: on === null ? null : { on, isLocked: models?.isProving === true || (!on && !canGoOn) },
    // With one switch for the whole tool, a second one for its only agent would say the same.
    agents:
      on !== null
        ? []
        : tool.agents.map((agent) => ({
            id: agent.id,
            name: agent.name,
            on: agent.on,
            // The server says no to this as well; here the user sees it before the press.
            isLocked: agent.on ? onCount === 1 : agent.reason?.includes("ACR_AGENTS_OFF") === true,
            hint: hintOf(agent, onCount),
          })),
    model: on ? (models?.agreed ?? null) : null,
    canChangeModel: canGoOn,
  };
}

function hintOf({ on, reason }: Tool["agents"][number], onCount: number): string | null {
  if (on && onCount === 1) return "The last one that is on, so it has to stay on.";
  return reason?.includes("ACR_AGENTS_OFF") ? "Kept off by the ACR_AGENTS_OFF setting." : null;
}

// ---------------------------------------------------------------------------------------------
// The window "Connect your AI": a list to tick
// ---------------------------------------------------------------------------------------------
// `isOn` null: it has no tick of its own, because nothing works without it. `setup`: the button for what the
// user has to do before it can be ticked.
export type Choice = {
  isOn: boolean | null;
  isLocked: boolean;
  isBusy: boolean;
  setup: "Install" | "Sign in" | "Fix" | null;
  text: string;
};

export function pickOf(tool: Tool, view: Pick<ConnectorsView, "isWindows">): Choice {
  const { state, on, isHeldOff, isSignedIn, models } = tool;
  const card = cardOf(tool, view);
  const isBusy = state === "checking" || models?.isProving === true;
  const isSignedOut = state === "needs_sign_in" || isSignedIn === false;
  const setup =
    isBusy || isHeldOff
      ? null
      : state === "not_found"
        ? "Install"
        : state === "cannot_start"
          ? "Fix"
          : isSignedOut
            ? "Sign in"
            : null;
  // What is on can always be taken off again.
  const isLocked = card.toolSwitch === null || card.toolSwitch.isLocked || (!on && setup !== null);
  const say = (text: string): Choice => ({ isOn: on, isLocked, isBusy, setup, text });
  if (isBusy || isHeldOff || state === "cannot_start") return say(card.text);
  if (setup === "Install") return say("Not on this computer yet.");
  if (setup === "Sign in") return say("On this computer, but you are not signed in.");
  if (on === null) return say("Leads the work, answers the chat and reviews. Tick who may build:");
  if (models?.offers.length === 0) return say(card.text);
  if (on) return say(`Gets new steps. The Lead prefers it for ${jobOf(tool)}.`);
  return say(
    models?.agreed
      ? "Off. It gets no new steps."
      : `Ready to add. The Lead would prefer it for ${jobOf(tool)}.`,
  );
}

// ---------------------------------------------------------------------------------------------
// The question before a tool of another company is switched on
// ---------------------------------------------------------------------------------------------
const isFree = (price: Price) => price !== null && price.input === 0 && price.output === 0;
const dollars = (amount: number) => `$${Number(amount.toFixed(4))}`;

export const priceText = (price: Price) =>
  price === null
    ? "price not known"
    : isFree(price)
      ? "free"
      : `${dollars(price.input)} in, ${dollars(price.output)} out`;

// Free ones first, then by company, as groups for a list to choose from.
export function modelGroups({
  offers,
}: NonNullable<Tool["models"]>): { title: string; models: ModelOffer[] }[] {
  const groups = new Map<string, ModelOffer[]>();
  for (const offer of offers) {
    const title = isFree(offer.price) ? "Free" : offer.company;
    groups.set(title, [...(groups.get(title) ?? []), offer]);
  }
  const byName = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
  return [...groups]
    .map(([title, models]) => ({ title, models: models.toSorted(byName) }))
    .toSorted(
      (a, b) => Number(b.title === "Free") - Number(a.title === "Free") || a.title.localeCompare(b.title),
    );
}

// Whose computers see the code, in words. `isOwn`: the tool's maker runs a service of its own in between.
export const companyBehind = (tool: string, company: string, isOwn: boolean): string =>
  isOwn ? `${tool}'s own service and the maker of this model` : `"${company}", the company behind this model`;

export type Question = { title: string; points: string[]; button: string; canAgree: boolean };

// `picked`: the id of the chosen model, "" while there is none.
export function questionFor(tool: Tool, picked: string): Question {
  const { name, models } = tool;
  const offer = models?.offers.find(({ id }) => id === picked);
  const who =
    offer === undefined
      ? "the company behind the model you choose"
      : companyBehind(name, offer.company, offer.company === models?.ownCompany);
  const points = [
    `Another company's AI will see your project's code: ${name} sends the files it works on to ${who}.`,
    `So far this app was only tested with ${name} and a pretend AI, never with a real one. Look closely at its first results.`,
  ];
  if (isCodex(tool)) {
    points.push(
      "You pay OpenAI yourself: the work counts against your ChatGPT plan, or costs money with an API key. Codex names no prices; look them up first. The allowance limits in this app only watch Claude.",
      "The list holds the models your version of Codex knows. Your plan may not have all of them.",
    );
  } else if (offer === undefined) {
    points.push(
      `Costs depend on the model and are paid through your own ${name} account, not through Claude.`,
    );
  } else if (isFree(offer.price)) {
    points.push(
      `${name} lists this model as free. A free service may keep what it is sent and learn from it; ${name}'s own pages say what counts.`,
    );
  } else {
    const price =
      offer.price === null
        ? `${name} gives no price for this model; look it up first.`
        : `${name} lists ${priceText(offer.price)} for each million tokens (pieces of text).`;
    points.push(
      `${price} You pay it through your own ${name} account. The allowance limits in this app only watch Claude.`,
    );
  }
  const isOn = tool.on === true;
  return {
    title: isOn ? `Choose another model for ${name}` : `Switch on ${name}?`,
    points,
    button: isOn ? "OK, use this model" : `OK, switch on ${name}`,
    canAgree: offer !== undefined && !(isOn && offer.id === models?.agreed),
  };
}

// A tool whose model the user has agreed to before goes on without the question, if it still has that model.
export const needsQuestion = ({ models }: Tool) =>
  models !== null && !models.offers.some(({ id }) => id === models.agreed);
