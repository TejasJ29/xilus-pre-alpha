// Which AIs the menu at the message box offers, in words. No drawing and no requests here.
import {
  canLeadNow,
  isCodex,
  memberProblem,
  type ConnectorsView,
  type CrewRole,
  type Tool,
} from "./connectors.ts";

export type ModelRow = { tool: string; model: string; name: string; isNow: boolean; asksFirst: boolean };
// `problem`: why none of its models can be chosen now.
export type ModelGroup = { id: string; title: string; rows: ModelRow[]; problem: string | null };

const titleOf = ({ id, name, maker }: Tool) =>
  isCodex({ id }) ? `${maker} (${name})` : id === "claude" ? "Claude" : name;

const ORDER = ["claude", "codex", "opencode"];

export function modelGroups(view: Pick<ConnectorsView, "crew" | "tools">, role: CrewRole): ModelGroup[] {
  const { crew, tools } = view;
  if (crew === null) return [];
  // eslint-disable-next-line security/detect-object-injection -- one of three names
  const now = crew[role];
  return tools
    .filter(({ isSupported }) => isSupported)
    .sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id))
    .map((tool) => {
      const isAble = canLeadNow(tool);
      const rows = tool.leadModels.map(({ id, name, isAgreed }) => ({
        ...{ tool: tool.id, model: id, name, asksFirst: !isAgreed },
        isNow: now.tool === tool.id && now.model === id,
      }));
      const why = tool.isHeldOff
        ? "a setting of the app keeps it off"
        : tool.on === false && rows.length > 0
          ? null
          : memberProblem({ ...now, tool: tool.id }, tools);
      const problem = isAble ? null : (why ?? "it did not say which models there are");
      return { id: tool.id, title: titleOf(tool), rows: isAble ? rows : [], problem };
    });
}

// On the button: who answers now, short enough for it.
export function modelLabel(
  view: ConnectorsView | null,
  role: CrewRole,
): { text: string; problem: string | null } {
  if (!view?.crew) return { text: "Model", problem: null };
  // eslint-disable-next-line security/detect-object-injection -- the same
  const member = view.crew[role];
  const text = member.name.split("/").at(-1) ?? member.name; // "maker/model" is too long for a button
  return { text, problem: memberProblem(member, view.tools) };
}

const matches = (row: ModelRow, words: string) =>
  words.split(/\s+/).every((word) => `${row.name} ${row.model}`.toLowerCase().includes(word));
export const searchGroups = (groups: ModelGroup[], text: string): ModelGroup[] => {
  const words = text.trim().toLowerCase();
  if (words === "") return groups;
  return groups
    .map((group) => ({ ...group, problem: null, rows: group.rows.filter((row) => matches(row, words)) }))
    .filter(({ rows }) => rows.length > 0);
};

// Files -------------------------------------------------------------------------------------
export const MAX_FILES = 5; // the server's own limit
export const MAX_BYTES = 5 * 1024 * 1024;
export const sizeText = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${Math.round(bytes / 1024)} KB`
      : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
