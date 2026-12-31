// The line beside the steps of a plan, like the one git tools draw beside commits: which lane each step is in,
// and how the line goes from one step to those that build on it. Only numbers, so it is tested without a page.
import type { Card } from "./runs.ts";

type Step = Pick<Card, "id" | "dependencies" | "column" | "row">;
export type Edge = { from: string; to: string; lane: number }; // `lane`: where the line runs down
export type Rail = { order: string[]; lanes: Map<string, number>; count: number; edges: Edge[] };

// The order of the plan, if no step then stands above one it needs. Otherwise by columns.
function inOrder<T extends Step>(steps: T[]): T[] {
  const at = new Map(steps.map(({ id }, index) => [id, index]));
  const isFine = steps.every(({ dependencies }, index) =>
    dependencies.every((id) => (at.get(id) ?? -1) < index),
  );
  return isFine ? steps : steps.toSorted((a, b) => a.column - b.column || a.row - b.row);
}

export function railOf(steps: Step[]): Rail {
  const sorted = inOrder(steps);
  const rows = new Map(sorted.map(({ id }, index) => [id, index]));
  const lanes = new Map<string, number>();
  const continued = new Set<string>(); // steps whose lane goes on in a later step
  const lastRow: number[] = []; // for each lane: the last row that still needs it
  const needsOf = (step: Step) => step.dependencies.filter((id) => rows.has(id));
  const lastUse = (id: string) =>
    Math.max(rows.get(id) ?? 0, ...sorted.flatMap((s, i) => (s.dependencies.includes(id) ? [i] : [])));

  sorted.forEach((step, row) => {
    // It goes on in the lane of a step it needs. Side by side they need lanes of their own.
    const parent = needsOf(step).find((id) => !continued.has(id));
    let lane = parent === undefined ? undefined : lanes.get(parent);
    if (parent !== undefined) continued.add(parent);
    if (lane === undefined) {
      const free = lastRow.findIndex((until) => until < row);
      lane = free === -1 ? lastRow.length : free;
    }
    lanes.set(step.id, lane);
    lastRow[lane] = Math.max(lastRow[lane] ?? 0, lastUse(step.id));
  });

  const row = (id: string) => rows.get(id) ?? 0;
  const drawn: Edge[] = [];
  // No step in between, and no line that has nothing to do with this one: they would look like one line.
  const isFree = (lane: number, from: string, to: string) =>
    sorted.every(({ id }) => row(id) <= row(from) || row(id) >= row(to) || lanes.get(id) !== lane) &&
    drawn.every(
      (other) =>
        other.lane !== lane ||
        other.from === from ||
        other.to === to ||
        row(other.to) <= row(from) ||
        row(other.from) >= row(to),
    );
  let count = Math.max(1, ...[...lanes.values()].map((lane) => lane + 1));
  const all = sorted.flatMap((step) => needsOf(step).map((from) => ({ from, to: step.id })));
  // First the lines that stay in the lane of their steps: the others go around them.
  const isStraight = ({ from, to }: { from: string; to: string }) => lanes.get(from) === lanes.get(to);
  for (const { from, to } of [...all.filter(isStraight), ...all.filter((edge) => !isStraight(edge))]) {
    const ends = [lanes.get(to) ?? 0, lanes.get(from) ?? 0];
    // The outer lane of the two first: a line then leaves the main one early and comes back late.
    const wanted = [...ends.sort((a, b) => b - a), ...Array(count).keys(), count];
    const lane = wanted.find((l) => isFree(l, from, to)) ?? count;
    count = Math.max(count, lane + 1);
    drawn.push({ from, to, lane });
  }
  return { order: sorted.map(({ id }) => id), lanes, count, edges: drawn };
}

export type Point = { x: number; y: number };
const CORNER = 8;
const HALF_SIGN = 11; // with some air

// From the sign of one step to the sign of the next. `x`: where it runs down; `gap`: half a sign and some air.
export function edgePath(from: Point, to: Point, x: number, gap: number): string {
  const side = (other: number) => (other > x ? -1 : 1);
  // Lanes that are close together leave less room for the corner, and for the air beside the sign.
  const cornerAt = (other: number) =>
    Math.max(2, Math.min(CORNER, Math.abs(to.y - from.y) / 2, Math.abs(other - x) - HALF_SIGN));
  const beside = (other: number) => side(other) * Math.min(gap, Math.abs(other - x) - cornerAt(other));
  const [out, back] = [cornerAt(from.x), cornerAt(to.x)];
  const start =
    from.x === x
      ? `M${x} ${from.y + gap}`
      : `M${from.x + beside(from.x)} ${from.y}H${x - side(from.x) * out}Q${x} ${from.y} ${x} ${from.y + out}`;
  const end =
    to.x === x
      ? `V${to.y - gap}`
      : `V${to.y - back}Q${x} ${to.y} ${x - side(to.x) * back} ${to.y}H${to.x + beside(to.x)}`;
  return start + end;
}

// Everything a step builds on and everything that builds on it, with itself.
export function pathOf(steps: Step[], id: string): Set<string> {
  const byId = new Map(steps.map((step) => [step.id, step]));
  const found = new Set([id]);
  const up = (at: string): void => {
    for (const need of byId.get(at)?.dependencies ?? []) {
      if (found.has(need)) continue;
      found.add(need);
      up(need);
    }
  };
  const down = (at: string): void => {
    for (const step of steps) {
      if (!step.dependencies.includes(at) || found.has(step.id)) continue;
      found.add(step.id);
      down(step.id);
    }
  };
  up(id);
  down(id);
  return found;
}
