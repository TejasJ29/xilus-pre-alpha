// Where each step stands on the canvas, and how the lines run between them. A line that skips a column gets a
// place of its own there, as if it were a thin card: so no line ever runs behind a card. Only numbers, so it is
// tested without a page.
import type { Card } from "./runs.ts";

export const CARD = { width: 248, height: 72 };
type Step = Pick<Card, "id" | "dependencies" | "column" | "row">;
export type Point = { x: number; y: number };
export type Line = { from: string; to: string; level: number; d: string };
export type Layout = {
  width: number;
  height: number;
  spots: Map<string, Point & { level: number }>; // the upper left corner of each card
  lines: Line[];
  isDown: boolean; // the work goes from top to bottom, otherwise from left to right
};

// "along" is the way the work goes, "beside" is across it.
const ACROSS = { along: CARD.width, beside: CARD.height, gapAlong: 76, gapBeside: 36 };
const DOWN = { along: CARD.height, beside: CARD.width, gapAlong: 60, gapBeside: 32 };
const BEND = 8; // how much room a line needs beside the cards

// `id`: null for a line that only passes by. `at`: its middle, beside the way of the work.
type Cell = { id: string | null; size: number; at: number; before: Cell[]; after: Cell[] };

const mean = (numbers: number[]) => numbers.reduce((sum, n) => sum + n, 0) / numbers.length;

function crossings(layers: Cell[][]): number {
  let count = 0;
  for (const [index, layer] of layers.entries()) {
    const place = new Map((layers[index + 1] ?? []).map((cell, at) => [cell, at]));
    const ends = layer.flatMap((cell, at) => cell.after.map((next) => [at, place.get(next) ?? 0] as const));
    for (const [a, b] of ends) for (const [c, d] of ends) if (a < c && b > d) count += 1;
  }
  return count;
}

// Each cell goes to the middle of those it belongs to, a few times there and back. The best order is kept.
function untangle(layers: Cell[][]): Cell[][] {
  let best = layers;
  let now = layers;
  for (let round = 0; round < 8 && crossings(best) > 0; round += 1) {
    const isForth = round % 2 === 0;
    const order = [...now];
    for (const index of isForth ? order.keys() : [...order.keys()].reverse()) {
      const place = new Map((order[index + (isForth ? -1 : 1)] ?? []).map((cell, at) => [cell, at]));
      const wish = new Map(
        (order[index] ?? []).map((cell, at) => {
          const others = (isForth ? cell.before : cell.after).flatMap((other) => place.get(other) ?? []);
          return [cell, others.length === 0 ? at : mean(others)];
        }),
      );
      order[index] = (order[index] ?? []).toSorted((a, b) => (wish.get(a) ?? 0) - (wish.get(b) ?? 0));
    }
    now = order;
    if (crossings(now) < crossings(best)) best = now;
  }
  return best;
}

type Block = Cell[]; // cells one after the other that share one place: the line through them is straight
type Pair = { left: Block; right: Block; room: number }; // two that stand beside each other in some column

// A step goes on in the block of the one it needs when both have only each other. Not when another line crosses
// theirs: two blocks could then each have to stand on the left of the other.
function blocksOf(layers: Cell[][]): Map<Cell, Block> {
  const blocks = new Map<Cell, Block>();
  for (const [index, layer] of layers.entries()) {
    const before = new Map((layers[index - 1] ?? []).map((cell, at) => [cell, at]));
    const ends = layer.flatMap((cell, at) => cell.before.map((last) => [before.get(last) ?? 0, at] as const));
    for (const [at, cell] of layer.entries()) {
      const [last] = cell.before;
      const from = last === undefined ? 0 : (before.get(last) ?? 0);
      const isCrossed = ends.some(([a, b]) => (a - from) * (b - at) < 0);
      const isAlone = cell.before.length === 1 && last?.after.length === 1 && !isCrossed;
      const block = (isAlone && last !== undefined && blocks.get(last)) || [];
      block.push(cell);
      blocks.set(cell, block);
    }
  }
  return blocks;
}

// As near as possible to where each wants to be, but with air between them. Once pushed one way and once the
// other; the middle of both has the air too, and prefers no side.
function apart(wishes: Map<Block, number>, pairs: Pair[]): Map<Block, number> {
  const [low, high] = [new Map(wishes), new Map(wishes)];
  const [atLow, atHigh] = [low, high].map((map) => (block: Block) => map.get(block) ?? 0) as [
    (block: Block) => number,
    (block: Block) => number,
  ];
  let isCrowded = true;
  for (let round = 0; isCrowded && round <= wishes.size; round += 1) {
    isCrowded = false;
    for (const { left, right, room } of pairs) {
      if (atLow(right) < atLow(left) + room) {
        low.set(right, atLow(left) + room);
        isCrowded = true;
      }
      if (atHigh(left) > atHigh(right) - room) {
        high.set(left, atHigh(right) - room);
        isCrowded = true;
      }
    }
  }
  return new Map([...wishes.keys()].map((block) => [block, (atLow(block) + atHigh(block)) / 2]));
}

const NEAR = 32;
// A line that is nearly straight looks like a mistake: what it joins gets one place, where there is room for it.
function straighten(places: Map<Block, number>, pairs: Pair[], links: [Block, Block][]): void {
  const at = (block: Block) => places.get(block) ?? 0;
  const way = ([a, b]: [Block, Block]) => Math.abs(at(a) - at(b));
  const groups = new Map([...places.keys()].map((block) => [block, new Set([block])]));
  const hasRoom = (group: Set<Block>, place: number) =>
    pairs.every(({ left, right, room }) => {
      const [isLeft, isRight] = [group.has(left), group.has(right)];
      if (isLeft && isRight) return false;
      return (isRight ? place : at(right)) - (isLeft ? place : at(left)) >= room - 0.01;
    });
  for (const link of links.toSorted((one, other) => way(one) - way(other))) {
    if (way(link) > NEAR) continue;
    const both = new Set(link.flatMap((block) => [...(groups.get(block) ?? [])]));
    const place = [...link.map(at), mean(link.map(at))].find((to) => hasRoom(both, to));
    if (place === undefined) continue;
    for (const block of both) {
      places.set(block, place);
      groups.set(block, both);
    }
  }
}

const ROUNDS = 80;
// Each block goes half of the way to the middle of those it belongs to, again and again, until all are quiet.
function settle(layers: Cell[][], gap: number): void {
  const blocks = blocksOf(layers);
  const blockOf = (cell: Cell): Block => blocks.get(cell) ?? [];
  const pairs = layers.flatMap((layer) =>
    layer.slice(1).map((cell, index) => {
      const before = layer[index] ?? cell;
      return { left: blockOf(before), right: blockOf(cell), room: (before.size + cell.size) / 2 + gap };
    }),
  );
  let places = apart(new Map([...blocks.values()].map((block) => [block, 0])), pairs);
  const at = (block: Block) => places.get(block) ?? 0;
  const friends = new Map(
    [...places.keys()].map((block) => [
      block,
      block.flatMap(({ before, after }) => [...before, ...after].map(blockOf).filter((b) => b !== block)),
    ]),
  );
  for (let round = 0; round < ROUNDS; round += 1) {
    const wishes = new Map(
      [...friends].map(([block, others]) => [
        block,
        others.length === 0 ? at(block) : (at(block) + mean(others.map(at))) / 2,
      ]),
    );
    const next = apart(wishes, pairs);
    const isQuiet = [...next].every(([block, place]) => Math.abs(place - at(block)) < 0.05);
    places = next;
    if (isQuiet) break;
  }
  const links = [...friends].flatMap(([block, others]) =>
    others.map((other): [Block, Block] => [block, other]),
  );
  straighten(places, pairs, links);
  for (const [cell, block] of blocks) cell.at = at(block);
}

function cellsOf(steps: Step[], size: number) {
  const byId = new Map(steps.map((step) => [step.id, step]));
  const cells = new Map<string, Cell>();
  const layers: Cell[][] = [];
  const add = (level: number, cell: Cell) => {
    while (layers.length <= level) layers.push([]);
    layers[level]?.push(cell);
    return cell;
  };
  const join = (a: Cell, b: Cell) => {
    a.after.push(b);
    b.before.push(a);
  };
  for (const { id, column } of steps.toSorted((a, b) => a.row - b.row)) {
    cells.set(id, add(column, { id, size, at: 0, before: [], after: [] }));
  }
  const ways = steps.flatMap((step) =>
    step.dependencies.flatMap((from) => {
      const [first, last, source] = [cells.get(from), cells.get(step.id), byId.get(from)];
      // Only forwards: a step that needs itself in a circle has no place to draw a line to.
      if (!first || !last || !source || source.column >= step.column) return [];
      const way = [first];
      for (let level = source.column + 1; level < step.column; level += 1) {
        way.push(add(level, { id: null, size: BEND, at: 0, before: [], after: [] }));
      }
      way.push(last);
      way.forEach((cell, index) => index > 0 && join(way[index - 1] ?? cell, cell));
      return [{ from, to: step.id, level: source.column, way }];
    }),
  );
  return { cells, layers, ways };
}

export function layoutOf(steps: Step[], isDown = false): Layout {
  const { along, beside, gapAlong, gapBeside } = isDown ? DOWN : ACROSS;
  const { cells, layers: first, ways } = cellsOf(steps, beside);
  const layers = untangle(first);
  settle(layers, gapBeside);

  const all = layers.flat();
  const top = Math.min(0, ...all.map(({ at, size }) => at - size / 2));
  for (const cell of all) cell.at = Math.round(cell.at - top);
  const start = (level: number) => level * (along + gapAlong);
  const point = (a: number, b: number): Point => (isDown ? { x: b, y: a } : { x: a, y: b });
  const text = ({ x, y }: Point) => `${x} ${y}`;

  const spots = new Map(
    steps.map(({ id, column }) => {
      const corner = point(start(column), (cells.get(id)?.at ?? 0) - beside / 2);
      return [id, { ...corner, level: column }];
    }),
  );
  const lines = ways.map(({ from, to, level, way }) => {
    const out = (index: number) => start(level + index) + along; // where the line leaves a column
    let d = `M${text(point(out(0), way[0]?.at ?? 0))}`;
    for (const [index, cell] of way.entries()) {
      const last = way[index - 1];
      if (last === undefined) continue;
      const [a, b] = [out(index - 1), start(level + index)];
      const half = (a + b) / 2;
      d += `C${text(point(half, last.at))} ${text(point(half, cell.at))} ${text(point(b, cell.at))}`;
      if (cell.id === null) d += `L${text(point(out(index), cell.at))}`;
    }
    return { from, to, level, d };
  });
  const depth = Math.max(0, start(layers.length) - gapAlong);
  const breadth = Math.max(0, ...all.map(({ at, size }) => at + size / 2));
  const { x: width, y: height } = point(depth, breadth);
  return { width, height, spots, lines, isDown };
}

// From the middle of one card to the middle of another, behind the cards.
export function talkPath({ spots }: Layout, a: string, b: string): string {
  const [from, to] = [a, b].map((id) => {
    const { x, y } = spots.get(id) ?? { x: 0, y: 0 };
    return `${x + CARD.width / 2} ${y + CARD.height / 2}`;
  });
  return `M${from}L${to}`;
}

export type View = { x: number; y: number; zoom: number };
export const ZOOM = { least: 0.35, most: 1.6, fit: 1.1 };
const EDGE = 32; // air around the plan
const FIGURE = 24; // what sits on top of a card

export const clampZoom = (zoom: number) => Math.min(ZOOM.most, Math.max(ZOOM.least, zoom));

// The whole plan in the middle, never larger than it is nice to read.
export function fitView(
  plan: { width: number; height: number },
  room: { width: number; height: number },
): View {
  const height = plan.height + FIGURE;
  const zoom = Math.max(
    ZOOM.least,
    Math.min(ZOOM.fit, (room.width - 2 * EDGE) / plan.width, (room.height - 2 * EDGE) / height),
  );
  return {
    x: Math.round((room.width - plan.width * zoom) / 2),
    y: Math.round((room.height - height * zoom) / 2 + FIGURE * zoom),
    zoom,
  };
}

const READABLE = 0.75;
// From left to right, as one reads, as long as that can be read. A long plan has more room from top to bottom.
// `more`: how many columns will still come, so that the plan does not turn around when they do.
export function layoutFor(steps: Step[], room: { width: number; height: number }, more = 0): Layout {
  const [across, down] = [layoutOf(steps), layoutOf(steps, true)];
  const width = across.width + more * (CARD.width + ACROSS.gapAlong);
  const height = down.height + more * (CARD.height + DOWN.gapAlong);
  const zoom = fitView({ ...across, width }, room).zoom;
  return zoom >= READABLE || zoom >= fitView({ ...down, height }, room).zoom ? across : down;
}

const SMALL = 0.6;
// What the user sees first: the whole plan, or, where that would be too small to read, the part around the card
// it is about now.
export function firstView(
  plan: { width: number; height: number },
  room: { width: number; height: number },
  spot?: Point,
): View {
  const all = fitView(plan, room);
  if (all.zoom >= SMALL || spot === undefined) return all;
  const zoom = READABLE;
  const place = (size: number, free: number, middle: number, edge: number) =>
    size * zoom <= free - edge - EDGE
      ? (free - size * zoom) / 2
      : Math.min(edge, Math.max(free - EDGE - size * zoom, free / 2 - middle * zoom));
  return {
    x: Math.round(place(plan.width, room.width, spot.x + CARD.width / 2, EDGE)),
    y: Math.round(place(plan.height, room.height, spot.y + CARD.height / 2, EDGE + FIGURE * zoom)),
    zoom,
  };
}

// Larger or smaller around one point of the window, which stays where it is.
export function zoomAt({ x, y, zoom }: View, factor: number, point: Point): View {
  const next = clampZoom(zoom * factor);
  const scale = next / zoom;
  return { x: point.x - (point.x - x) * scale, y: point.y - (point.y - y) * scale, zoom: next };
}

const LEFT_OVER = 96;
// However far it is moved, a piece of the plan stays in sight.
export function keepInSight(
  view: View,
  plan: { width: number; height: number },
  room: { width: number; height: number },
): View {
  const within = (at: number, size: number, free: number) =>
    Math.min(free - LEFT_OVER, Math.max(LEFT_OVER - size * view.zoom, at));
  return {
    ...view,
    x: within(view.x, plan.width, room.width),
    y: within(view.y, plan.height, room.height),
  };
}

// The smallest move that brings a card into the free part of the window.
export function reveal(view: View, spot: Point, room: { width: number; height: number }): View {
  const move = (at: number, size: number, free: number) =>
    at < EDGE ? EDGE - at : at + size > free - EDGE ? Math.max(EDGE - at, free - EDGE - at - size) : 0;
  const x = view.x + spot.x * view.zoom;
  const y = view.y + spot.y * view.zoom;
  return {
    ...view,
    x: view.x + move(x, CARD.width * view.zoom, room.width),
    y: view.y + move(y, CARD.height * view.zoom, room.height),
  };
}
