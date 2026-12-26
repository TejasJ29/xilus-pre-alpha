// What the list of projects in the sidebar shows, in words for the user. No page in here, so it can be
// tested. The server decides what is there; see core/src/run/projects.ts.
type Repo = { id: string; name: string; place: string; isLocked: boolean };
export type ProjectsView = {
  current: string;
  problem: string | null;
  repos: Repo[];
  downloading: string | null;
  downloadProblem: string | null;
};
export type GithubView = {
  state: "ready" | "no_tool" | "signed_out" | "no_answer";
  repos: { name: string; isPrivate: boolean }[];
};
export type LocalRow = { id: string; name: string; hint: string; isCurrent: boolean; isLocked: boolean };
export type GithubRow = { id: string; name: string; hint: string; isPrivate: boolean; isBusy: boolean };

// A search box only helps when there is something to search.
export const SEARCH_FROM = 8;

const has = (search: string, ...texts: string[]) =>
  texts.some((text) => text.toLowerCase().includes(search.trim().toLowerCase()));

// The chosen one first, so that it is in sight however long the list is.
export function localRows({ repos, current }: ProjectsView, search: string): LocalRow[] {
  const isTwice = ({ name, id }: Repo) => repos.some((other) => other.name === name && other.id !== id);
  return repos
    .filter(({ name, place }) => has(search, name, place))
    .map((repo) => ({
      ...{ id: repo.id, name: repo.name, isLocked: repo.isLocked, isCurrent: repo.id === current },
      hint: repo.isLocked ? "this app" : isTwice(repo) ? repo.place : "",
    }))
    .toSorted((a, b) => Number(b.isCurrent) - Number(a.isCurrent));
}

// The owner is only named when it is not the one most of them belong to.
export function githubRows(
  { repos }: GithubView,
  { downloading }: Pick<ProjectsView, "downloading">,
  search: string,
): GithubRow[] {
  const ownerOf = (name: string) => name.split("/")[0]!;
  const counts = new Map<string, number>();
  for (const { name } of repos) counts.set(ownerOf(name), (counts.get(ownerOf(name)) ?? 0) + 1);
  const usual = [...counts].toSorted((a, b) => b[1] - a[1])[0]?.[0];
  return repos
    .filter(({ name }) => has(search, name))
    .map(({ name, isPrivate }) => ({
      ...{ id: name, name: name.split("/")[1] ?? name, isPrivate, isBusy: name === downloading },
      hint: ownerOf(name) === usual ? "" : ownerOf(name),
    }));
}

export function githubNote(view: GithubView | null): string | null {
  if (view === null) return "Looking on GitHub...";
  switch (view.state) {
    case "no_tool":
      return "To see your GitHub projects too, install GitHub's tool from cli.github.com and start the app again.";
    case "signed_out":
      return "To see your GitHub projects too, run gh auth login in a terminal and press Look again.";
    case "no_answer":
      return "GitHub did not answer. Press Look again.";
    default:
      return null;
  }
}

export const problemNote = (name: string, problem: string | null) =>
  problem === null ? null : `${name} is not ready for building: ${problem}.`;
