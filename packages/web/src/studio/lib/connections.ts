// What the start window and the page "AI tools" need to know about the AI tools on this computer. No drawing
// and no requests here, so the rules can be tested without a browser. The server decides what can work, and
// the words for each state are the same as on the Tessera page (connectors.ts).
import { inLocalTime } from "../../tessera/allowance.ts";
import {
  cardOf,
  CREW_ROLES,
  isLeading,
  jobsOf,
  jobsText,
  type ConnectorsView,
  type Crew,
  type Guide,
  type Tone,
  type Tool as SharedTool,
  type ToolContext,
} from "../../tessera/connectors.ts";

const STATES = [
  "checking",
  "ready",
  "off",
  "needs_sign_in",
  "coming_later",
  "cannot_start",
  "not_found",
] as const satisfies SharedTool["state"][];
export type ToolState = (typeof STATES)[number];

export type Tool = SharedTool;
type ToolAgent = Tool["agents"][number];
type ToolModels = NonNullable<Tool["models"]>;
export type Connections = ConnectorsView;

// How the figure of a tool stands on the floor.
export type Presence = "looking" | "lit" | "dim" | "gone";
export type ToolLook = { presence: Presence; status: string; tone: "good" | "plain" | "problem" | "you" };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const textOrNull = (value: unknown) => (typeof value === "string" && value.trim() !== "" ? value : null);
const text = (value: unknown) => textOrNull(value) ?? "";
const boolOrNull = (value: unknown) => (typeof value === "boolean" ? value : null);

function readAgent(value: unknown): ToolAgent[] {
  if (!isRecord(value) || typeof value.id !== "string") return [];
  return [
    {
      id: value.id,
      name: text(value.name) || value.id,
      on: value.on === true,
      available: value.available === true,
      reason: textOrNull(value.reason),
    },
  ];
}

function readPrice(value: unknown): ToolModels["offers"][number]["price"] {
  if (!isRecord(value) || typeof value.input !== "number" || typeof value.output !== "number") return null;
  return { input: value.input, output: value.output };
}

function readModels(value: unknown): ToolModels | null {
  if (!isRecord(value)) return null;
  const offers = Array.isArray(value.offers) ? value.offers : [];
  return {
    offers: offers.flatMap((offer: unknown) =>
      isRecord(offer) && typeof offer.id === "string"
        ? [{ id: offer.id, company: text(offer.company), price: readPrice(offer.price) }]
        : [],
    ),
    agreed: textOrNull(value.agreed),
    ownCompany: text(value.ownCompany),
    isProving: value.isProving === true,
  };
}

function readLeadModels(value: unknown): Tool["leadModels"] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((model: unknown) =>
    isRecord(model) && typeof model.id === "string"
      ? [{ id: model.id, name: text(model.name) || model.id, isAgreed: model.isAgreed === true }]
      : [],
  );
}

// All three or nothing: half an answer would name the wrong one.
function readCrew(value: unknown): Crew | null {
  if (!isRecord(value)) return null;
  const members = CREW_ROLES.flatMap((role) => {
    // eslint-disable-next-line security/detect-object-injection -- one of three names
    const member = value[role];
    if (!isRecord(member) || typeof member.tool !== "string" || typeof member.model !== "string") return [];
    const { tool, model } = member;
    return [{ tool, model, name: text(member.name) || model, isChosen: member.isChosen === true }];
  });
  const [lead, reviewer, chat] = members;
  return members.length === 3 ? { lead: lead!, reviewer: reviewer!, chat: chat! } : null;
}

// Null when the answer is not what was agreed. A state this page does not know counts as "coming later",
// so a newer server never makes a tool look ready by mistake.
export function readConnections(data: unknown): Connections | null {
  if (!isRecord(data) || !Array.isArray(data.tools)) return null;
  const tools = data.tools.flatMap((value: unknown): Tool[] => {
    if (!isRecord(value) || typeof value.id !== "string") return [];
    return [
      {
        id: value.id,
        name: text(value.name) || value.id,
        maker: text(value.maker),
        state: STATES.find((known) => known === value.state) ?? "coming_later",
        isSupported: value.isSupported === true,
        isInstalled: boolOrNull(value.isInstalled),
        isSignedIn: boolOrNull(value.isSignedIn),
        on: boolOrNull(value.on),
        isHeldOff: value.isHeldOff === true,
        version: textOrNull(value.version),
        why: textOrNull(value.why),
        note: textOrNull(value.note),
        installCommand: textOrNull(value.installCommand),
        installUrl: safeLink(textOrNull(value.installUrl)),
        signInCommand: textOrNull(value.signInCommand),
        agents: Array.isArray(value.agents) ? value.agents.flatMap(readAgent) : [],
        models: readModels(value.models),
        leadModels: readLeadModels(value.leadModels),
      },
    ];
  });
  return {
    checkedAt: textOrNull(data.checkedAt),
    isChecking: data.isChecking === true,
    isWindows: data.isWindows === true,
    tools,
    crew: readCrew(data.crew),
  };
}

// The end of a look, and of the proof that a tool keeps its limits, is no event: the page has to ask again.
export const isMoving = ({ isChecking, tools }: Connections) =>
  isChecking || tools.some(({ state, models }) => state === "checking" || models?.isProving === true);
const CANNOT_LEAD: ToolState[] = ["not_found", "cannot_start", "needs_sign_in"];
// The tool the Lead works with, so nothing goes without it. While nobody has chosen, the usual one counts only
// if it can work: otherwise another is as good.
export const isNeeded = (tool: Tool, crew?: Crew | null) =>
  tool.isSupported &&
  isLeading(tool, crew) &&
  (!crew || crew.lead.isChosen || !CANNOT_LEAD.includes(tool.state));
// For the window "Connect your AI": the tool that leads, and the others this app can give work to.
export function connectList({ tools, crew }: { tools: Tool[]; crew?: Crew | null }): {
  needed: Tool | null;
  extras: Tool[];
} {
  const supported = tools.filter(({ isSupported }) => isSupported);
  const needed = supported.find((tool) => isNeeded(tool, crew)) ?? null;
  // Codex first: more people have an account that includes it.
  const extras = supported.filter((tool) => tool !== needed);
  return { needed, extras: extras.toSorted((a, b) => Number(b.id === "codex") - Number(a.id === "codex")) };
}
// Whether that window opens by itself: once for everybody, and later only when the user has to do something.
export const offersConnect = (view: Connections | null, hasSeen: boolean): boolean =>
  view !== null && !isMoving(view) && (!hasSeen || gate(view).isYours);
export const readyAgents = ({ tools }: Connections) =>
  tools.flatMap(({ agents }) => agents.filter(({ on, available }) => on && available));

// Only web addresses may become links.
export function safeLink(url: string | null): string | null {
  if (url === null) return null;
  try {
    const { protocol, href } = new URL(url);
    return protocol === "https:" || protocol === "http:" ? href : null;
  } catch {
    return null;
  }
}

// The server's own reasons name branches of this app, and buttons as another page calls them.
const PLAIN: [RegExp, string][] = [
  [/; check again, or merge \S+ into \S+ yourself with git and then check again, or drop the plan/g, ""],
  [
    /; merge (\S+) into (\S+) yourself with git and then check again, or drop the plan/g,
    ". Merge $1 into $2 yourself with git and check again, or give up this work",
  ],
  [/\bpress Try again\b/gi, "press Start this step over"],
  [/\bpress OK again\b/g, "say yes again"],
  [/^the user stopped the /, "you stopped the "],
  [/; commit or stash them first$/, ". Save them with git first (a commit), then try again"],
];

export const plainReason = (value: string) =>
  inLocalTime(PLAIN.reduce((text, [from, to]) => text.replace(from, to), value));

// The words of the chat, which the other page shares. "Try again" is a button of the chat here too.
export const chatLabel = (value: string) =>
  value
    .replace("Look at the result", "Look at it")
    .replace("Open preview shows", "Open the preview shows")
    .replace("Xilus's own check", "the app's own check");
export const chatWords = (value: string) => asSentence(chatLabel(value));

// The server's short reasons start small and have no full stop.
export const sentence = (value: string) => asSentence(plainReason(value));

function asSentence(value: string): string {
  const trimmed = value.trim();
  if (trimmed === "") return "";
  const start = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  return /[.!?…]$/.test(start) ? start : `${start}.`;
}

const TONES: Record<Tone, ToolLook["tone"]> = { good: "good", warn: "you", bad: "problem", quiet: "plain" };

export function toolLook(tool: Tool, view: ToolContext): ToolLook {
  const { badge } = cardOf(tool, view);
  // The lamp is only for what the user has to do. A tool that nobody needs may be missing.
  const tone = badge.tone === "warn" && !isNeeded(tool, view.crew) ? "plain" : TONES[badge.tone];
  const isBusy = tool.state === "checking" || tool.models?.isProving === true;
  return {
    presence: isBusy
      ? "looking"
      : tool.state === "ready"
        ? "lit"
        : tool.state === "not_found"
          ? "gone"
          : "dim",
    status: badge.text.replace(/\.+$/, ""),
    tone,
  };
}

// The start window is short: what can work, and the one thing to do if nothing can. All the rest, with the
// switches and the models, is on the page "AI tools".
export type StartWords = ToolLook & { text: string; workers: string[]; guide: Guide | null };

export function startWords(tool: Tool, view: ToolContext): StartWords {
  const card = cardOf(tool, view);
  const { state, models, agents, isHeldOff } = tool;
  const say = (words: string, more: Partial<StartWords> = {}): StartWords => ({
    ...toolLook(tool, view),
    ...{ text: words, workers: [], guide: null },
    ...more,
  });
  if (state === "checking") return say("Looking for it on this computer.");
  if (!tool.isSupported) return say("This app cannot give it work yet. You do not have to do anything.");
  if (isHeldOff || models?.isProving) return say(card.text);
  if (isNeeded(tool, view.crew)) {
    if (state !== "ready") return say(card.text, { guide: card.guide });
    const why = tool.why === null ? "" : `${sentence(tool.why)} `;
    const jobs = jobsOf(tool, view.crew);
    const lead = `${jobsText(jobs)} ${jobs.length === 1 ? "works" : "work"} with it.`;
    return say(`${why}${lead} These can build:`, {
      workers: agents
        .filter(({ on, available }) => on && available)
        .map(({ name }) => (card.model === null ? name : `${name} (${card.model})`)),
      guide: card.guide,
    });
  }
  switch (state) {
    case "ready":
      return card.model === null
        ? say("It can build too.")
        : say("It can build too, with this model:", { workers: [card.model] });
    case "off":
      return say(
        models === null || models.agreed
          ? "You switched it off."
          : "It is here, and stays off until you switch it on.",
      );
    case "not_found":
      return say("It is not on this computer. You do not need it, and can add it at any time.");
    case "needs_sign_in":
      return say(
        "You are not signed in to it, so it gets no work. The steps are in the settings, under AI tools.",
      );
    default:
      return say(card.text);
  }
}

// Whether the start window can be passed, and what to say beside the button. `isYours`: the user has to do
// something first. Null: the server has not said anything yet.
export type Gate = { open: boolean; isYours: boolean; text: string };
export function gate(connections: Connections | null): Gate {
  const wait = (words: string): Gate => ({ open: false, isYours: false, text: words });
  const yours = (words: string): Gate => ({ open: false, isYours: true, text: words });
  if (connections === null) return wait("");
  const { crew } = connections;
  // Without it there is no Lead to talk to, whoever else could build.
  const needed = connections.tools.find((tool) => isLeading(tool, crew));
  if (needed === undefined) return wait("The app does not know any AI tool it can work with.");
  if (crew !== null && !crew.lead.isChosen && CANNOT_LEAD.includes(needed.state)) {
    return yours("Choose who leads. One AI is enough.");
  }
  const other = crew === null ? "" : " Or choose another Lead.";
  switch (needed.state) {
    case "not_found":
      return yours(
        `Install ${needed.name}, then start the app again.${crew === null ? " Nothing works without it." : other}`,
      );
    case "cannot_start":
      return yours(`${needed.name} has to start before anything can be built.${other}`);
    case "needs_sign_in":
      return yours(`Sign in to ${needed.name}, then check again.${other}`);
  }
  // Switched off, nothing is sent to it, also not by the Lead.
  if (needed.on === false && !needed.models?.isProving && !isMoving(connections)) {
    if (needed.isHeldOff) return yours(`The ACR_AGENTS_OFF setting keeps ${needed.name} off.${other}`);
    return needed.isSignedIn === false
      ? yours(`Sign in to ${needed.name}, then check again.${other}`)
      : yours(`${needed.name} leads, but it is switched off. Switch it on.${other}`);
  }
  if (needed.on === false) return wait("Still looking.");
  const ready = readyAgents(connections).length;
  if (ready > 0) {
    const words = ready === 1 ? "1 agent can work for you." : `${ready} agents can work for you.`;
    return { open: true, isYours: false, text: words };
  }
  if (isMoving(connections)) return wait("Still looking.");
  return needed.isHeldOff
    ? yours(`The ACR_AGENTS_OFF setting keeps ${needed.name} off.`)
    : yours(`Switch on at least one agent of ${needed.name} to go on.`);
}
