// The commands of the message box: a "/" as its first character opens a list of them (box-list.js). Each one is
// only another way to press what the page has already, so it goes by the action of that button.

// The name, its icon, what it does, and other words people type for it. What is about the message comes first.
const COMMANDS = [
  ["plan", "list-checks", "Plan first, build nothing yet", ""],
  ["model", "bot", "Choose who answers", "ai"],
  ["files", "file-text", "Attach pictures or text files", "attach upload pictures images"],
  ["team", "users", "Choose a team", "agents"],
  ["preview", "eye", "Look at the finished work", "website"],
  ["stop", "square", "Stop the answer", "cancel"],
  ["new", "plus", "Start a new chat", "chat clear reset"],
  ["talk", "message-square", "Just talk with one AI", "chat"],
  ["canvas", "workflow", "See the steps as a picture", "steps"],
  ["office", "building-2", "See everybody at work", "agents"],
  ["decisions", "scroll-text", "See who decided what, and why", "log history why"],
  ["settings", "settings", "Open the settings", "config options"],
  ["connect", "plug", "Connect your AI", "login"],
  ["keys", "keyboard", "See all keyboard shortcuts", "help shortcuts"],
] as const;

// What the message box is part of, and what can be done there now.
export type BoxState = {
  place: "home" | "lead" | "talk"; // the first page, a chat with the Lead, the plain chat
  isPlanMode: boolean;
  isAnswering: boolean;
  canPickTeam: boolean;
  hasTalk: boolean; // the plain chat has begun already, so there can be another one
  previewOf: string | null; // the plan whose finished work can be looked at
};
export type Command = {
  name: string; // without the "/"
  icon: string;
  text: string;
  also: string;
  action: string; // see ACTIONS in screen.js
  id: string | null; // what the action is about
};

type Name = (typeof COMMANDS)[number][0];

export function commandsFor(state: BoxState): Command[] {
  const isHome = state.place === "home";
  const isTalk = state.place === "talk";
  // Which button each one presses. False: there is no such button here now, so the command is not offered.
  const actions: Record<Name, string | false> = {
    plan: !isTalk && (isHome ? "home-plan-mode" : "chat-plan-mode"),
    model: "model-menu",
    files: "attach",
    team: isHome && state.canPickTeam && "open-team",
    preview: state.previewOf !== null && "open-preview",
    stop: state.isAnswering && (isTalk ? "talk-stop" : "chat-stop"),
    new: !isHome && "nav-home",
    talk: isHome ? "home-talk" : (!isTalk || state.hasTalk) && "talk-new",
    canvas: "nav-canvas",
    office: "nav-office",
    decisions: "nav-decisions",
    settings: "open-settings",
    connect: "open-connect",
    keys: "open-keys",
  };
  return COMMANDS.flatMap(([name, icon, text, also]) => {
    // eslint-disable-next-line security/detect-object-injection -- one of the names above
    const action = actions[name];
    if (action === false) return [];
    const id = name === "preview" ? state.previewOf : null;
    return [
      { name, icon, also, action, id, text: name === "plan" && state.isPlanMode ? "Leave plan mode" : text },
    ];
  });
}

// What is typed of a command: the one word from the very beginning up to the cursor. Null: none is being typed.
export function commandAt(text: string, cursor: number): string | null {
  return /^\/(\S*)$/.exec(text.slice(0, cursor))?.[1] ?? null;
}

// The names that begin with it, and then those that go by another word too. One letter is too little for that.
export function findCommands(commands: Command[], typed: string): Command[] {
  const wanted = typed.toLowerCase();
  const isNamed = ({ name }: Command) => name.startsWith(wanted);
  const isMeant = ({ also }: Command) =>
    wanted.length > 1 && also.split(" ").some((word) => word.startsWith(wanted));
  return [
    ...commands.filter(isNamed),
    ...commands.filter((command) => !isNamed(command) && isMeant(command)),
  ];
}

// "/plan" with a space behind it: what follows is the message, meant for plan mode. The other commands take no
// words, so behind them a space says that it was no command.
export const isPlanWish = (text: string, cursor: number): boolean =>
  /^\/plan\s$/i.test(text.slice(0, cursor));
