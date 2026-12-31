// The office: who has a desk, where everybody is, and how they walk there. Only rules, so they are tested
// without a page. Drawn by office-draw.js, moved by office.js. One unit is one tile of the floor.
import type { ChatSummary } from "./chat.ts";
import type { Card, CardState, Run } from "./runs.ts";

export type Point = { x: number; y: number };
// "out": nobody has begun yet. "home": the step is finished.
export type Place = "out" | "desk" | "check" | "review" | "lead" | "you" | "home";
// `key`: a step gets another id when its plan starts, but it stays the same step (as keysOf in step-parts.js).
export type Worker = { key: string; card: Card; run: Run; chatId: string | null; place: Place };

// More cannot be told apart on a screen, and every one of them has to be drawn.
export const MAX_DESKS = 12;

export function placeOf({ state, step, isPaused }: Pick<Card, "state" | "step" | "isPaused">): Place {
  switch (state) {
    case "Checking":
      return "check";
    case "Reviewing":
      return step >= 4 ? "lead" : "review"; // after the reviewer the Lead decides
    case "Waiting for approval":
      return "you";
    case "Done":
      return "home";
    case "Waiting":
      return isPaused ? "desk" : "out";
    case "Cancelled":
      return "out";
    default:
      return "desk";
  }
}

const isOver = ({ state }: Card) => state === "Done" || state === "Cancelled";
const AT_WORK: CardState[] = ["Starting", "Working", "Trying again", "Checking", "Reviewing"];
const isAtWork = ({ state }: Card) => AT_WORK.includes(state);

export type PlanAtWork = { run: Run; chatId: string | null };

// The plans that go on now. With none of them: the newest one that was built, as it was left.
// `stays`: plans that are still shown for a moment, although all of them is done.
export function plansAtWork(runs: Run[], chats: ChatSummary[], stays: string[] = []): PlanAtWork[] {
  const known = runs.flatMap((run) => {
    const chat = chats.find(({ planIds }) => planIds.includes(run.id));
    const isReplaced = chat !== undefined && chat.planIds.at(-1) !== run.id && run.plan.status !== "approved";
    // Put away, but nobody works unseen.
    const isPutAway = chat?.archived === true && !run.tasks.some(isAtWork);
    if (isPutAway || isReplaced || !run.tasks.some(({ kind }) => kind === "task")) return [];
    return [{ run, chatId: chat?.id ?? null }];
  });
  const open = known.filter(({ run }) => stays.includes(run.id) || run.tasks.some((card) => !isOver(card)));
  return open.length > 0 ? open : known.filter(({ run }) => run.plan.status === "approved").slice(0, 1);
}

const IMPORTANCE: Record<Place, number> = {
  ...{ you: 0, desk: 1, check: 1, review: 1, lead: 1 },
  ...{ out: 2, home: 3 },
};

// Who gets a desk. `before`: the keys at the desks until now; whoever has a desk keeps it. `least`: so many desks
// there are in any case, so that the room does not change when a step is given up.
export function seatWorkers(
  plans: PlanAtWork[],
  before: (string | null)[] = [],
  least = 0,
): { desks: (Worker | null)[]; left: number } {
  const all = plans.flatMap(({ run, chatId }) =>
    run.tasks
      .filter(({ kind }) => kind === "task")
      .map((card, index): Worker => {
        return { key: `${run.id}-${index + 1}`, card, run, chatId, place: placeOf(card) };
      })
      .filter(({ card }) => card.state !== "Cancelled"),
  );
  const chosen = new Set(
    [...all].sort((a, b) => IMPORTANCE[a.place] - IMPORTANCE[b.place]).slice(0, MAX_DESKS),
  );
  const wanted = all.filter((worker) => chosen.has(worker));
  const count = Math.max(wanted.length, Math.min(least, MAX_DESKS));
  const desks: (Worker | null)[] = Array.from({ length: count }, (_, index) => {
    return wanted.find(({ key }) => key === before[index]) ?? null;
  });
  const seated = new Set(desks);
  const others = wanted.filter((worker) => !seated.has(worker));
  return { desks: desks.map((worker) => worker ?? others.shift() ?? null), left: all.length - wanted.length };
}

// ---------------------------------------------------------------------------------------------
// The room
// ---------------------------------------------------------------------------------------------
const ACROSS = 3.4; // from one desk to the next beside it
const BEHIND = 3.1; // and to the one behind it
const SEAT = 0.85; // how far behind its desk somebody sits

export type Room = {
  width: number;
  depth: number;
  desks: Point[];
  aisles: number[]; // y of the ways between the rows
  gaps: number[]; // x of the ways between the desks
  stations: { check: Point; lead: Point; review: Point; you: Point };
  door: Point;
};

export function roomFor(count: number): Room {
  const most = count > 6 ? 4 : 3;
  const columns = Math.max(1, Math.min(count, most)); // one or two desks stand in the middle
  const rows = Math.max(1, Math.ceil(count / columns));
  const width = Math.ceil(most * ACROSS + 1.8);
  const left = (width - columns * ACROSS) / 2;
  // In front there is so much floor that no name of a desk covers the sign of who waits there for the user.
  const depth = Math.ceil(6.8 + rows * BEHIND);
  return {
    width,
    depth,
    desks: Array.from({ length: count }, (_, index) => ({
      x: left + ACROSS * ((index % columns) + 0.5),
      y: 5.4 + BEHIND * Math.floor(index / columns),
    })),
    aisles: Array.from({ length: rows + 1 }, (_, row) => 3.75 + BEHIND * row),
    gaps: Array.from({ length: columns + 1 }, (_, column) => left + ACROSS * column),
    stations: {
      check: { x: width * 0.2, y: 1.3 },
      lead: { x: width * 0.5, y: 1.3 },
      review: { x: width * 0.8, y: 1.3 },
      you: { x: width * 0.5, y: depth - 0.55 },
    },
    door: { x: 0.4, y: 3.75 + BEHIND * rows },
  };
}

// With the same shape every desk that was there is where it was, so nobody has to jump.
export const isSameRoom = (a: Room, b: Room): boolean =>
  a.width === b.width && a.depth === b.depth && a.desks[0]?.x === b.desks[0]?.x;

// Before a station several can stand: beside each other, and then in a second row. Everybody has a place of its
// own there, so nobody has to move when another one comes or goes.
const AROUND = [0, 0.95, -0.95, 1.85, -1.85];
const FROM_WALL = [0, 0.95, 1.85, -0.95, -1.85]; // the places near a wall come last
const SECOND_ROW = [0.47, -0.47, 1.4, -1.4, 2.3, -2.3, 3.2];
const SIDE: Record<string, number> = { check: 1, review: -1 }; // from there to the middle of the room

// Where somebody stands or sits. `stand`: which of the places before a station.
export function spotOf(room: Room, place: Place, desk: number, stand = 0): Point {
  if (place === "out" || place === "home") return room.door;
  if (place === "desk") {
    const { x, y } = room.desks[desk] ?? room.door;
    return { x, y: y - SEAT };
  }
  const { x, y } = room.stations[place];
  const first = place in SIDE ? FROM_WALL : AROUND;
  const isBehind = stand >= first.length;
  const aside = (isBehind ? SECOND_ROW[stand - first.length] : first[stand]) ?? 0;
  const row = isBehind ? 0.6 : 0;
  return { x: x + aside * (SIDE[place] ?? 1), y: place === "you" ? y - row : y + 1.35 + row };
}

// On the wall to the left there is a place for the tile of each step. They are read from the outside inwards, as
// one stands before them.
const COLUMNS = 4;
export const TILE_WIDE = 0.8;
export const tilePlace = (index: number) => ({
  y: 1 + (COLUMNS - 1 - (index % COLUMNS)) * (TILE_WIDE + 0.08),
  row: Math.floor(index / COLUMNS),
});
export const tileRows = (count: number): number => Math.ceil(count / COLUMNS);
// Where somebody stands who lays its tile.
export const wallSpot = (index: number): Point => ({ x: 0.9, y: tilePlace(index).y + TILE_WIDE / 2 });

// Once a whole plan is in the user's project, a light goes over its tiles: from one corner to the other.
const WAVE_NEXT_MS = 90; // from one tile to the one beside it or under it
const WAVE_TILE_MS = 480;
const waveBegin = (index: number) => ((index % COLUMNS) + Math.floor(index / COLUMNS)) * WAVE_NEXT_MS;
// How bright a tile is, from 0 to 1. `passed`: the time since the wave began.
export function waveLight(index: number, passed: number): number {
  const share = (passed - waveBegin(index)) / WAVE_TILE_MS;
  return share <= 0 || share >= 1 ? 0 : Math.sin(share * Math.PI);
}
export const waveTime = (indexes: number[]): number => Math.max(0, ...indexes.map(waveBegin)) + WAVE_TILE_MS;

// The plans that are in the user's project by now.
export const plansInMain = (runs: Run[]): string[] =>
  runs.filter(({ plan }) => plan.final?.state === "merged").map(({ id }) => id);

const nearest = (all: number[], way: (one: number) => number) =>
  all.reduce((best, one) => (way(one) < way(best) ? one : best));

const WALL_LANE = 1.65;
// Who comes from the wall or goes there leaves room for the others who stand before it.
const laneOf = ({ x, y }: Point) => (x < 1 && y < 4.5 ? WALL_LANE : x);

// Along the aisles and through the gaps, so that nobody walks over a desk.
export function wayTo(room: Room, from: Point, to: Point): Point[] {
  const aisleBy = ({ y }: Point) => nearest(room.aisles, (aisle) => Math.abs(aisle - y));
  const [first, last] = [aisleBy(from), aisleBy(to)];
  const [out, into] = [laneOf(from), laneOf(to)];
  const gap = nearest(room.gaps, (x) => Math.abs(x - out) + Math.abs(x - into));
  const between = first === last ? [] : [first, last].map((y) => ({ x: gap, y }));
  // Who goes only one step to the side does not go around.
  const isBeside = Math.abs(from.y - to.y) < 0.01 && Math.abs(from.x - to.x) < ACROSS / 2;
  const around = [
    ...[from, { x: out, y: from.y }, { x: out, y: first }, ...between],
    ...[{ x: into, y: last }, { x: into, y: to.y }, to],
  ];
  return (isBeside ? [from, to] : around).filter((point, index, all) => {
    const before = all[index - 1];
    return before === undefined || Math.hypot(point.x - before.x, point.y - before.y) > 0.01;
  });
}

export const lengthOf = (way: Point[]) =>
  way.slice(1).reduce((sum, { x, y }, index) => sum + Math.hypot(x - way[index]!.x, y - way[index]!.y), 0);

function pointAt(way: Point[], distance: number): Point {
  let left = Math.max(0, distance);
  for (let index = 1; index < way.length; index += 1) {
    const [a, b] = [way[index - 1]!, way[index]!];
    const part = Math.hypot(b.x - a.x, b.y - a.y);
    if (left <= part) {
      const share = left / part;
      return { x: a.x + (b.x - a.x) * share, y: a.y + (b.y - a.y) * share };
    }
    left -= part;
  }
  return way.at(-1)!;
}

const ROUND = 0.35;
// The middle between a little earlier and a little later: that makes every corner round.
export function walkAt(way: Point[], distance: number): Point {
  const length = lengthOf(way);
  const near = Math.min(ROUND, distance, Math.max(0, length - distance));
  const [a, b] = [pointAt(way, distance - near), pointAt(way, distance + near)];
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

const TILES_PER_SECOND = 3.6;
export const walkTime = (way: Point[]) =>
  Math.min(3600, Math.max(500, (lengthOf(way) / TILES_PER_SECOND) * 1000));

// Begins and ends softly, and is steady in between. `isRunning`: it is on its feet already and only turns.
export function softly(share: number, isRunning = false): number {
  if (isRunning) return 2 * softly(0.5 + share / 2) - 1;
  const RAMP = 0.18;
  const speed = 1 / (1 - RAMP);
  if (share <= 0) return 0;
  if (share >= 1) return 1;
  if (share < RAMP) return (speed * share * share) / (2 * RAMP);
  if (share > 1 - RAMP) return 1 - (speed * (1 - share) ** 2) / (2 * RAMP);
  return speed * (share - RAMP / 2);
}

// ---------------------------------------------------------------------------------------------
// In words, for the top of the page and for who cannot see the picture
// ---------------------------------------------------------------------------------------------
export function officeText(workers: { place: Place; card: Card }[]): string {
  const busy = workers.filter(
    ({ card, place }) =>
      ["desk", "check", "review", "lead"].includes(place) &&
      card.state !== "Blocked" &&
      card.isPaused !== true,
  );
  return busy.length === 0 ? "Nobody is at work" : `${busy.length} at work`;
}
