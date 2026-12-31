// What the page says about the project on GitHub, and in the window before anything is sent. No page in
// here, so it can be tested. The server decides what is there; see core/src/run/github.ts.
export type Repo = { name: string; isPrivate: boolean; canPush: boolean; url: string };
export type ProjectState = {
  state: "ready" | "no_tool" | "signed_out" | "offline";
  login: string | null;
  project: string;
  branch: string | null;
  commit: string | null;
  repo: Repo | null;
  otherRemote: boolean;
  relation: "new" | "same" | "ahead" | "behind" | "diverged" | null;
  unsent: number;
  newer: number;
  problem: string | null;
};
export type PlanPreview = {
  repo: Repo;
  base: string;
  branch: string;
  commit: string;
  title: string;
  body: string;
  url: string | null;
};
// What the user can press.
export type Op = "publish" | "send" | "get";
export type Summary = { text: string; steps: string[]; ops: { op: Op; label: string }[] };

const commits = (n: number) => `${n} ${n === 1 ? "commit" : "commits"}`;
export const visibility = (isPrivate: boolean) => (isPrivate ? "private" : "public");

const SIGN_IN = "Run gh auth login in a terminal and follow it.";
const AGAIN = "Press Look again.";

// The line or two in the sidebar.
export function summaryOf(state: ProjectState): Summary {
  const say = (text: string, ops: Summary["ops"] = [], steps: string[] = []) => ({ text, ops, steps });
  if (state.state === "no_tool") {
    return say(
      "GitHub is not connected.",
      [],
      ["Install GitHub's tool from cli.github.com.", SIGN_IN, "Start the app again."],
    );
  }
  if (state.state === "signed_out") return say("GitHub is not connected.", [], [SIGN_IN, AGAIN]);
  if (state.state === "offline") return say("GitHub could not be reached. Check your internet connection.");
  const as = `Signed in as ${state.login}.`;
  if (state.problem !== null) return say(`${as} ${sentence(state.problem)}`);
  if (state.repo === null) {
    return state.otherRemote
      ? say(`${as} ${state.project} is kept somewhere else than GitHub.`)
      : say(`${as} ${state.project} is not on GitHub.`, [{ op: "publish", label: "Put on GitHub" }]);
  }
  const { repo, branch, relation } = state;
  const where = `${as} ${repo.name}, ${visibility(repo.isPrivate)}, branch ${branch}.`;
  const send = repo.canPush ? [{ op: "send" as const, label: "Send to GitHub" }] : [];
  const noRight = repo.canPush ? "" : " You may not send to it.";
  switch (relation) {
    case "same":
      return say(`${where} All of it is there.`);
    case "new":
      return say(`${where} Nothing of it is there yet.${noRight}`, send);
    case "ahead":
      return say(`${where} ${commits(state.unsent)} not sent.${noRight}`, send);
    case "behind":
      return say(`${where} GitHub has ${commits(state.newer)} more.`, [
        { op: "get", label: "Get newer work" },
      ]);
    case "diverged":
      return say(
        `${where} ${commits(state.unsent)} not sent, and GitHub has ${commits(state.newer)} you do not have. Join them with git in a terminal (git pull), then look again.`,
      );
    default:
      return say(where);
  }
}

const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1).replace(/[.\s]*$/, "")}.`;

// The sentences of the window before a press: exactly what goes where.
export function confirmText(op: Op, state: ProjectState, name: string, isPrivate: boolean): string[] {
  if (op === "publish") {
    return [
      `A new ${visibility(isPrivate)} repository ${state.login}/${name || "..."} is made on GitHub.`,
      `The branch ${state.branch} of ${state.project} is sent there, with its whole history.`,
      isPrivate ? "Only you, and people you invite, can see it." : "Everybody on the internet can see it.",
    ];
  }
  const repo = state.repo!;
  const to = `${repo.name} on GitHub, which is ${visibility(repo.isPrivate)}`;
  if (op === "get") {
    return [
      `${commits(state.newer)} from ${to}, come into ${state.branch} of ${state.project}. Nothing is sent.`,
    ];
  }
  const what = state.relation === "new" ? "The whole history of it" : commits(state.unsent);
  return [
    `${what}, from the branch ${state.branch} of ${state.project}, goes to ${to}.`,
    ...(repo.isPrivate ? [] : ["Everybody on the internet can see it."]),
  ];
}

export function pullRequestText({ repo, branch, base }: PlanPreview): string[] {
  return [
    `The branch ${branch} goes to ${repo.name} on GitHub, which is ${visibility(repo.isPrivate)}.`,
    `A pull request asks to bring it into ${base} there, with this title and text:`,
    ...(repo.isPrivate ? [] : ["Everybody on the internet can see it."]),
  ];
}

export const suggestedName = (project: string) =>
  project
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[-.]+|-+$/g, "")
    .slice(0, 100) || "project";
