// The figures, as rows of tiles. b: body, s: body in shade, v: violet, l: light violet, d: hole (eyes).
// Every figure is 12 tiles wide, so they can stand side by side on one floor.

export const COLS = 12;

const SPRITES = {
  // The AI tools of the start window.
  claude: [
    "..v..vv..v..",
    "..vv.vv.vv..",
    "..vvvvvvvv..",
    ".bbbbbbbbbb.",
    ".bddbbbbddb.",
    ".bddbbbbddb.",
    ".bbbbbbbbbb.",
    ".sbbddddbbs.",
    "..ssssssss..",
    ".vbbbbbbbbv.",
    ".v.bbbbbb.v.",
    "...ss..ss...",
    "...ss..ss...",
  ],
  opencode: [
    ".llllllllll.",
    "bbbbbbbbbbbb",
    "bddddddddddb",
    "bddlddddlddb",
    "bddlddddlddb",
    "bddddddddddb",
    "bddddllldddb",
    "bbbbbbbbbbbb",
    "....ssss....",
    "..vvvvvvvv..",
    "..v.bbbb.v..",
    "....b..b....",
    "...ss..ss...",
  ],
  codex: [
    "....bbbb....",
    "...bbbbbb...",
    "..bbssssbb..",
    "..bddddddb..",
    "..bdlddldb..",
    "..bddddddb..",
    "..bbssssbb..",
    "..bbbbbbbb..",
    ".bbbvvvvbbb.",
    ".bbbbvvbbbb.",
    ".bbbbbbbbbb.",
    "..bbbbbbbb..",
    "...ss..ss...",
  ],
  gemini: [
    ".....ll.....",
    ".....ll.....",
    "....llll....",
    "..llbbbbll..",
    "llbbbbbbbbll",
    "..bddbbddb..",
    "..bddbbddb..",
    "..bbbbbbbb..",
    "...sbbbbs...",
    "...bvvvvb...",
    "....vvvv....",
    "....s..s....",
    "...ss..ss...",
  ],
  antigravity: [
    "....llll....",
    "...lddddl...",
    "..bldlldlb..",
    ".bbbddddbbb.",
    "bbbbbbbbbbbb",
    "svssvssvssvs",
    ".ssssssssss.",
    "....vvvv....",
    "............",
    ".....vv.....",
    "............",
    "....v..v....",
    "............",
  ],
  // The crew that builds.
  lead: [
    ".....ll.....",
    "....llll....",
    ".....vv.....",
    "..bbbbbbbb..",
    ".bbbbbbbbbb.",
    ".bbddbbddbb.",
    ".bbddbbddbb.",
    ".bbbbbbbbbb.",
    ".sbbbddbbbs.",
    "..ssssssss..",
    ".vvvvvvvvvv.",
    ".v.vvvvvv.v.",
    "...ss..ss...",
  ],
  frontend: [
    "....vvvvv...",
    "..vvvvvvvvv.",
    ".vvvvvvvvvv.",
    "..bbbbbbbb..",
    "..bdbbbbdb..",
    "..bdbbbbdb..",
    "..bbbbbbbb..",
    "..sbbddbbs..",
    "...ssssss..l",
    ".bvbbbbbbvbs",
    "...bbbbbb..s",
    "...bbbbbb..s",
    "...ss..ss...",
  ],
  backend: [
    "....llll....",
    "...vvllvv...",
    "..vvvllvvv..",
    ".vvvvvvvvvv.",
    "..bbbbbbbb..",
    "..bddbbddb..",
    "..bbbbbbbb..",
    "..sbddddbs..",
    "...ssssss...",
    ".bvbbvvbbvb.",
    ".b.bbvvbb.b.",
    "...bbbbbb...",
    "...ss..ss...",
  ],
  pipeline: [
    "...vvvvvv...",
    "..v......v..",
    "..vbbbbbbv..",
    ".vvbbbbbbvv.",
    ".vvbdbbdbvv.",
    ".vvbdbbdbvv.",
    "...bbbbbb...",
    "...sbddbs...",
    "....ssss....",
    ".bbbbbbbbbb.",
    ".b.vlvlvl.b.",
    "...bbbbbb...",
    "...ss..ss...",
  ],
  analyst: [
    "...bbbbbb...",
    "..bbbbbbbb..",
    "..bbbbbbbb..",
    ".vvvvbbvvvv.",
    ".vddvvvvddv.",
    ".vvvvbbvvvv.",
    "..bbbbbbbb..",
    "..sbbddbbs..",
    "...ssssss...",
    ".bbbblvbbbb.",
    ".b.bblvbb.b.",
    "...bbbbbb...",
    "...ss..ss...",
  ],
  app: [
    "..bbbbbbbb..",
    "..bvvvvvvb..",
    "..bvvvvvvb..",
    "..bvdvvdvb..",
    "..bvdvvdvb..",
    "..bvvvvvvb..",
    "..bvvddvvb..",
    "..bvvvvvvb..",
    ".sbbbllbbbs.",
    ".s.bbbbbb.s.",
    "...ss..ss...",
    "...ss..ss...",
    "...ss..ss...",
  ],
  builder: [
    "...bbbbbb...",
    "..bbbbbbbb..",
    ".bbbbbbbbbb.",
    ".vvvvvvvvvv.",
    ".vddvvvvddv.",
    ".vvvvvvvvvv.",
    ".bbbbbbbbbb.",
    ".sbbbddbbbs.",
    "..ssssssss..",
    ".bbvvvvvvbb.",
    ".b.bbbbbb.b.",
    "...bbbbbb...",
    "...ss..ss...",
  ],
  reviewer: [
    "...vvvvvv...",
    "..vllllllv..",
    ".vllddddllv.",
    ".vlddllddlv.",
    ".vlddllddlv.",
    ".vllddddllv.",
    "..vllllllv..",
    "...vvvvvv...",
    "....ssss....",
    "..bbbbbbbb..",
    ".bb.bbbb.bb.",
    "....bbbb....",
    "...ss..ss...",
  ],
  // Agents the user or the Lead adds.
  horns: [
    "..l......l..",
    "..vl....lv..",
    "..vvvvvvvv..",
    ".vvvvvvvvvv.",
    ".vvddvvddvv.",
    ".vvddvvddvv.",
    ".vvvvvvvvvv.",
    ".svddddddvs.",
    "..ssssssss..",
    ".bbbbbbbbbb.",
    ".b.bbbbbb.b.",
    "...bbbbbb...",
    "...ss..ss...",
  ],
  ears: [
    "...bb..bb...",
    "...bl..lb...",
    "...bl..lb...",
    "..bbbbbbbb..",
    "..bdbbbbdb..",
    "..bdbbbbdb..",
    "..bbbllbbb..",
    "..sbbbbbbs..",
    "...ssssss...",
    "..vvvvvvvv..",
    ".b.vvvvvv.b.",
    "...bbbbbb...",
    "...ss..ss...",
  ],
  tuft: [
    ".....l......",
    "....ll.l....",
    "...llllll...",
    "..bbbbbbbb..",
    ".bbbbbbbbbb.",
    ".bdbbbbbbdb.",
    ".bdbbbbbbdb.",
    ".bbbbddbbbb.",
    ".ssssssssss.",
    "..ssssssss..",
    "..vvvvvvvv..",
    "...ss..ss...",
    "...ss..ss...",
  ],
};

export type SpriteName = keyof typeof SPRITES;
export const ROWS = 13;
export const SPRITE_NAMES = Object.keys(SPRITES) as SpriteName[];
export const spriteOf = (name: SpriteName): string[] =>
  // eslint-disable-next-line security/detect-object-injection -- the type only allows our own names
  SPRITES[name];

export type Tile = { x: number; y: number; kind: string };

export function tilesOf(name: SpriteName): Tile[] {
  return spriteOf(name).flatMap((row, y) =>
    [...row].flatMap((kind, x) => (kind === "." ? [] : [{ x, y, kind }])),
  );
}

const isName = (value: string): value is SpriteName => SPRITE_NAMES.some((name) => name === value);
const ADDED: SpriteName[] = ["horns", "ears", "tuft"];

// Which figure an agent gets. `role`: the server's id of the role ("frontend", "added-2"), or a tool's id.
export function spriteFor(role: string | null | undefined): SpriteName {
  const number = Number(/^added-(\d+)$/.exec(role ?? "")?.[1] ?? 0);
  if (number > 0) return ADDED[(number - 1) % ADDED.length] ?? "horns";
  return role && isName(role) ? role : "builder";
}

// A number from 0 to 1 that is always the same for the same tile, so nothing flickers when it is drawn again.
export function noise(x: number, y: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return n - Math.floor(n);
}

// Where a tile is while its figure comes together. 0: scattered, 1: in place. Each tile starts at its own
// time, the feet first, so the figure grows from the floor. In whole tiles, so the grid is never left.
export function tileAt({ x, y }: Tile, progress: number): { x: number; y: number; alpha: number } {
  const start = ((ROWS - y) / ROWS) * 0.45 + noise(x, y) * 0.2;
  const own = Math.min(1, Math.max(0, (progress - start) / 0.35));
  const left = (1 - own) ** 2;
  return {
    x: x + Math.round((noise(y, x) - 0.5) * 9 * left),
    y: y - Math.round((2 + noise(x + 9, y) * 7) * left),
    alpha: own === 0 ? 0 : 0.35 + 0.65 * own,
  };
}
