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
  // What it can lead, review or chat with. `isAgreed`: the user need not be asked before.
  leadModels: { id: string; name: string; isAgreed: boolean }[];
};

export const CREW_ROLES = ["lead", "reviewer", "chat"] as const;
export type CrewRole = (typeof CREW_ROLES)[number];
// `isChosen` false: nobody chose, so it is the usual one, or the reviewer and the chat go with the Lead.
export type Member = { tool: string; model: string; name: string; isChosen: boolean };
export type Crew = Record<CrewRole, Member>;
export type ConnectorsView = {
  checkedAt: string | null;
  isChecking: boolean;
  isWindows: boolean;
  tools: Tool[];
  crew: Crew | null; // null: this server cannot say, and then it is the tool without a switch of its own
};
export type ToolContext = { isWindows: boolean; crew?: Crew | null };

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
  "A switch counts for new steps at once. A step that a Claude agent has begun goes on, also after a fix. With OpenCode or Codex switched off, nothing new is sent to it, whatever job it has: only what is running now may end. Press Stop on a step to end it now.";

const ROLE_NAMES: Record<CrewRole, string> = { lead: "Lead", reviewer: "reviewer", chat: "chat" };
// What this tool does beside building.
export function jobsOf(tool: Pick<Tool, "id" | "isSupported" | "on">, crew: Crew | null = null): CrewRole[] {
  if (crew === null) return tool.isSupported && tool.on === null ? [...CREW_ROLES] : [];
  // eslint-disable-next-line security/detect-object-injection -- one of three names
  return CREW_ROLES.filter((role) => crew[role].tool === tool.id);
}
export const isLeading = (tool: Pick<Tool, "id" | "isSupported" | "on">, crew?: Crew | null) =>
  jobsOf(tool, crew).includes("lead");

// "The Lead, the reviewer and the chat". Null: nobody.
export function jobsText(jobs: CrewRole[]): string | null {
  // eslint-disable-next-line security/detect-object-injection -- the same
  const names = jobs.map((role) => `the ${ROLE_NAMES[role]}`);
  const last = names.pop();
  if (last === undefined) return null;
  const all = names.length === 0 ? last : `${names.join(", ")} and ${last}`;
  return all.charAt(0).toUpperCase() + all.slice(1);
}
const works = (jobs: CrewRole[]) => (jobs.length === 1 ? "works" : "work");

// For a tool with a switch for each of its agents.
function switchesText(tool: Tool, crew: Crew | null | undefined): string {
  const jobs = jobsOf(tool, crew);
  const who = jobsText(jobs);
  if (who === null) return "The switches decide which of its agents can get new steps.";
  const stay = jobs.includes("lead") ? ", and one of them has to stay on" : "";
  return `${who} ${works(jobs)} with ${tool.name}, also with a model you switch off here. The switches decide who can get new steps${stay}.`;
}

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
export const isCodex = ({ id }: Pick<Tool, "id">) => id === "codex";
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

function textOf(tool: Tool, crew?: Crew | null): string {
  const { name, state, models, why } = tool;
  const jobs = jobsOf(tool, crew);
  const who = jobsText(jobs);
  if (state === "checking") return "The app is looking at this tool.";
  if (tool.isHeldOff) {
    const uses = jobs.length === 1 ? "still uses it" : "still use it";
    const lead =
      who === null ? "" : tool.on === null ? ` ${who} ${uses}.` : ` ${who} cannot work until then.`;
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
      const more = who === null ? "" : ` ${who} ${works(jobs)} with it too.`;
      return `${name} can get new steps. The Lead prefers it for ${jobOf(tool)}.${more}`;
    }
    if (who !== null) {
      return `${name} is switched off. ${who} cannot work until you switch it on, or choose another AI for that.`;
    }
    return models.agreed === null
      ? `${name} is off until you switch it on. First you see what it means and choose a model.`
      : `You switched ${name} off. It gets no new steps.`;
  }
  if (state === "off") {
    return isLeading(tool, crew)
      ? "All of its agents are off, so nobody can get new steps. Switch one on."
      : `All of its agents are off, so they get no new steps.${who === null ? "" : ` ${who} still ${works(jobs)} with it.`}`;
  }
  const text = switchesText(tool, crew);
  return why ? `${why} ${text}` : text;
}

export function cardOf(tool: Tool, view: ToolContext): Card {
  const isInstallable = tool.state === "not_found" || tool.state === "cannot_start";
  const guide = isInstallable ? installGuide(tool, view.isWindows) : signInGuide(tool, view.isWindows);
  const { models, isHeldOff, on, state } = tool;
  const isUsable = state === "ready" || state === "off";
  // Off is always possible. On only when there is something to switch on.
  const canGoOn = isUsable && !isHeldOff && (models === null || models.offers.length > 0);
  const onCount = tool.agents.filter((agent) => agent.on).length;
  // While it leads, the Lead needs somebody to give work to.
  const isLast = onCount === 1 && isLeading(tool, view.crew);
  return {
    badge: badgeOf(tool),
    facts: factsOf(tool),
    text: textOf(tool, view.crew),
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
            isLocked: agent.on ? isLast : agent.reason?.includes("ACR_AGENTS_OFF") === true,
            hint: hintOf(agent, isLast),
          })),
    model: on ? (models?.agreed ?? null) : null,
    canChangeModel: canGoOn,
  };
}

function hintOf({ on, reason }: Tool["agents"][number], isLast: boolean): string | null {
  if (on && isLast) return "The last one that is on, so it has to stay on.";
  return reason?.includes("ACR_AGENTS_OFF") ? "Kept off by the ACR_AGENTS_OFF setting." : null;
}

// ---------------------------------------------------------------------------------------------
// The window "Connect your AI": a list to tick
// ---------------------------------------------------------------------------------------------
// `isOn` null: it has no tick of its own, only one for each of its agents. `setup`: the button for what the
// user has to do before it can be ticked.
export type Choice = {
  isOn: boolean | null;
  isLocked: boolean;
  isBusy: boolean;
  setup: "Install" | "Sign in" | "Fix" | null;
  text: string;
};

export function pickOf(tool: Tool, view: ToolContext): Choice {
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
// Who leads, who reviews and who chats
// ---------------------------------------------------------------------------------------------
// Codex names its models only when the user is signed in, so before that nothing else tells that it can.
export const canEverLead = (tool: Tool) => tool.isSupported && (tool.leadModels.length > 0 || isCodex(tool));
// It can be chosen now. The switches of Claude's agents, and the setting for them, are only about building.
export const canLeadNow = ({ leadModels, state, isSignedIn, isHeldOff, on }: Tool) =>
  leadModels.length > 0 &&
  (state === "ready" || state === "off") &&
  isSignedIn !== false &&
  !(isHeldOff && on !== null);

// Null: it can work. Otherwise why not, as the end of a sentence.
export function memberProblem({ tool: id }: Member, tools: Tool[]): string | null {
  const tool = tools.find((one) => one.id === id);
  if (tool === undefined) return "this app does not know that AI";
  if (tool.state === "checking") return null;
  if (tool.state === "not_found") return `${tool.name} is not on this computer`;
  if (tool.state === "cannot_start") return `${tool.name} does not start`;
  if (tool.state === "needs_sign_in" || tool.isSignedIn === false)
    return `you are not signed in to ${tool.name}`;
  if (tool.on === false) return `${tool.name} is switched off`;
  return null;
}

// The line under "Who leads?".
export function leadText({ crew, tools }: Pick<ConnectorsView, "crew" | "tools">): string {
  if (crew === null) return "";
  const { lead } = crew;
  const problem = memberProblem(lead, tools);
  if (lead.isChosen)
    return problem === null ? `${lead.name} leads.` : `${lead.name} cannot lead now: ${problem}.`;
  return problem === null
    ? `Pick one. Until you do, ${lead.name} leads.`
    : "Pick one. One AI is enough: it does everything until you choose more.";
}

export const ONE_IS_ENOUGH =
  "You only have to choose who leads. Who builds, reviews and chats goes along with that, and you can change it later in Settings, under Connectors.";
export const CREW_MEANS =
  "The reviewer and the plain chat go with the Lead until you choose for them. With a Claude Lead, that means Claude's smaller models.";

export type CrewRow = { role: CrewRole; title: string; text: string; member: Member; problem: string | null };
export function crewRows({ crew, tools }: Pick<ConnectorsView, "crew" | "tools">): CrewRow[] {
  if (crew === null) return [];
  const row = (role: CrewRole, title: string, text: string): CrewRow => {
    // eslint-disable-next-line security/detect-object-injection -- one of three names
    const member = crew[role];
    return { role, title, text, member, problem: memberProblem(member, tools) };
  };
  return [
    row("lead", "Lead", "Talks with you about the project, makes the plans and answers the agents."),
    row("reviewer", "Reviewer", "Reads every finished step before you see it."),
    row("chat", "Just chat", "Answers in the chat that has no project."),
  ];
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

// In place of the first point and the title, when it is asked to do more than build.
function jobQuestion(
  tool: Tool,
  role: CrewRole,
  who: string,
): Pick<Question, "title" | "button"> & { sees: string } {
  const { name } = tool;
  if (role === "chat") {
    return {
      title: `Let ${name} answer the chat?`,
      button: `OK, let ${name} answer`,
      sees: `What you write in the plain chat goes to another company: ${name} sends it to ${who}.`,
    };
  }
  if (role === "reviewer") {
    return {
      title: `Let ${name} review?`,
      button: `OK, let ${name} review`,
      sees: `Another company's AI will see your project's code: ${name} reads every finished step and sends what it reads to ${who}.`,
    };
  }
  const builds = tool.on === true ? "" : " It is switched on for building too.";
  return {
    title: `Let ${name} lead?`,
    button: `OK, let ${name} lead`,
    sees: `Another company's AI will see your project's code: ${name} makes the plans, and also reviews and chats until you choose others for that. It sends what it reads, and what you write, to ${who}.${builds}`,
  };
}

// `picked`: the id of the chosen model, "" while there is none. `role`: not for building, but for this job.
export function questionFor(tool: Tool, picked: string, role?: CrewRole): Question {
  const { name, models } = tool;
  const offer = models?.offers.find(({ id }) => id === picked);
  const who =
    offer === undefined
      ? "the company behind the model you choose"
      : companyBehind(name, offer.company, offer.company === models?.ownCompany);
  const job = role === undefined ? null : jobQuestion(tool, role, who);
  const points = [
    job?.sees ??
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
  if (job !== null) return { title: job.title, points, button: job.button, canAgree: offer !== undefined };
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
