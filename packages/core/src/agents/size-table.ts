// Which AI fits which size of step (SPEC section 14). Data, beside the routing table: edit it here when a
// better agent comes along. Only agents that are installed, connected and switched on are ever chosen; the
// app never switches one on. OpenCode and Codex use the model the user chose, so their place here is an
// assumption about such a model.
export const SIZES = ["small", "normal", "heavy"] as const;
export type Size = (typeof SIZES)[number];

// `fits`: right for this size. `otherwise`: what else does it, best first, when none of those can be used.
export const SIZE_TABLE: Record<Size, { means: string; fits: string[]; otherwise: string[] }> = {
  small: {
    means: "one small, clear change: a text, a setting, a few lines in one file",
    fits: ["claude-haiku", "opencode"],
    otherwise: ["claude-sonnet", "codex", "claude-opus"],
  },
  normal: {
    means: "usual building work",
    fits: ["claude-sonnet", "codex"],
    otherwise: ["claude-opus", "opencode", "claude-haiku"],
  },
  heavy: {
    means: "many files, hard logic, security, or a design that other steps build on",
    fits: ["claude-opus", "codex"],
    otherwise: ["claude-sonnet", "opencode", "claude-haiku"],
  },
};

// How strong each one is. A step that does not get through goes to a higher number.
export const STRENGTH: Record<string, number> = {
  "claude-haiku": 1,
  opencode: 1,
  "claude-sonnet": 2,
  codex: 3,
  "claude-opus": 3,
};

const strengthOf = (id: string) => (Object.hasOwn(STRENGTH, id) ? STRENGTH[id]! : 0);

export const isSize = (value: unknown): value is Size => (SIZES as readonly unknown[]).includes(value);

// The agent for a step of this size. `chosen` stays when it fits, or when the table knows nothing better.
export function pickForSize(size: Size, chosen: string, available: string[]): string {
  const { fits, otherwise } = SIZE_TABLE[size];
  if (available.includes(chosen) && fits.includes(chosen)) return chosen;
  return [...fits, ...otherwise].find((id) => available.includes(id)) ?? chosen;
}

// Who a step goes to after `current`: the weakest one that is stronger, or, when `current` cannot be used
// at all, one as strong. Those that fit the size come first. Null: nobody, so the user decides.
export function strongerThan(
  current: string,
  size: Size,
  available: string[],
  { isUnusable = false } = {},
): string | null {
  const floor = strengthOf(current);
  const { fits } = SIZE_TABLE[size];
  const better = available.filter(
    (id) =>
      id !== current && (strengthOf(id) > floor || (isUnusable && strengthOf(id) === floor && floor > 0)),
  );
  const ranked = better.toSorted(
    (a, b) => strengthOf(a) - strengthOf(b) || Number(fits.includes(b)) - Number(fits.includes(a)),
  );
  return ranked[0] ?? null;
}
