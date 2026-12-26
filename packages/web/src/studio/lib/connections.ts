// What the start window and the page "AI tools" need to know about the AI tools on this computer. No drawing
// and no requests here, so the rules can be tested without a browser. The server decides what can work, and
// the words for each state are the same as on the Tessera page (connectors.ts).
import { inLocalTime } from "../../tessera/allowance.ts";
import {
  cardOf,
  type ConnectorsView,
  type Guide,
  type Tone,
  type Tool as SharedTool,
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
      },
    ];
  });
  return {
    checkedAt: textOrNull(data.checkedAt),
    isChecking: data.isChecking === true,
    isWindows: data.isWindows === true,
    tools,
  };
}

// The end of a look, and of the proof that a tool keeps its limits, is no event: the page has to ask again.
export const isMoving = ({ isChecking, tools }: Connections) =>
  isChecking || tools.some(({ state, models }) => state === "checking" || models?.isProving === true);
// The Lead, the chat and the reviewer work with this one, so nothing goes without it. It has a switch for each
// of its agents and none for the whole.
export const isNeeded = ({ isSupported, on }: Tool) => isSupported && on === null;
// For the window "Connect your AI": the tool nothing works without, and the others this app can give work to.
export function connectList({ tools }: Pick<Connections, "tools">): { needed: Tool | null; extras: Tool[] } {
  const supported = tools.filter(({ isSupported }) => isSupported);
  const needed = supported.find(isNeeded) ?? null;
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

export function toolLook(tool: Tool, view: Pick<Connections, "isWindows">): ToolLook {
  const { badge } = cardOf(tool, view);
  // The lamp is only for what the user has to do. A tool that nobody needs may be missing.
  const tone = badge.tone === "warn" && !isNeeded(tool) ? "plain" : TONES[badge.tone];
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

export function startWords(tool: Tool, view: Pick<Connections, "isWindows">): StartWords {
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
  if (isNeeded(tool)) {
    if (state !== "ready") return say(card.text, { guide: card.guide });
    const why = tool.why === null ? "" : `${sentence(tool.why)} `;
    return say(`${why}The Lead, the chat and the reviewer work with it. These can build:`, {
      workers: agents.filter(({ on, available }) => on && available).map(({ name }) => name),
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
        models?.agreed ? "You switched it off." : "It is here, and stays off until you switch it on.",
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
  // Without it there is no Lead to talk to, whoever else could build.
  const needed = connections.tools.find(isNeeded);
  if (needed === undefined) return wait("The app does not know any AI tool it can work with.");
  switch (needed.state) {
    case "not_found":
      return yours(`Install ${needed.name}, then start the app again. Nothing works without it.`);
    case "cannot_start":
      return yours(`${needed.name} has to start before anything can be built.`);
    case "needs_sign_in":
      return yours(`Sign in to ${needed.name}, then check again.`);
  }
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
