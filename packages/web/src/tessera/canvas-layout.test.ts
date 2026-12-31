import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CARD,
  firstView,
  fitView,
  keepInSight,
  layoutFor,
  layoutOf,
  reveal,
  talkPath,
  zoomAt,
} from "./canvas-layout.ts";

// As runs.ts gives them their columns: one further than the last step they need.
function plan(...needs: [string, ...string[]][]) {
  const columns = new Map<string, number>();
  const used = new Map<number, number>();
  return needs.map(([id, ...dependencies]) => {
    const column = Math.max(-1, ...dependencies.map((need) => columns.get(need) ?? -1)) + 1;
    columns.set(id, column);
    const row = used.get(column) ?? 0;
    used.set(column, row + 1);
    return { id, dependencies, column, row };
  });
}
const numbersIn = (d: string) => (d.match(/-?[\d.]+/g) ?? []).map(Number);

it("knows how large a card is", () => {
  const css = readFileSync(new URL("canvas.css", import.meta.url), "utf8");
  const card = css.slice(css.indexOf("\n.node {"));
  expect(card).toMatch(
    new RegExp(`^\\s*\\.node \\{[^}]*width: ${CARD.width}px;[^}]*height: ${CARD.height}px;`),
  );
});

describe("the places of the steps", () => {
  it("puts steps that follow each other on one straight line", () => {
    const { spots, lines, height } = layoutOf(plan(["lead"], ["a", "lead"], ["b", "a"]));
    expect([...spots.values()].map(({ y }) => y)).toEqual([0, 0, 0]);
    expect(height).toBe(CARD.height);
    expect(lines.map(({ d }) => d)).toEqual(["M248 36C286 36 286 36 324 36", "M572 36C610 36 610 36 648 36"]);
  });

  it("puts what comes before and after in the middle of steps side by side", () => {
    const { spots } = layoutOf(
      plan(["lead"], ["a", "lead"], ["b", "lead"], ["c", "lead"], ["end", "a", "b", "c"]),
    );
    expect(spots.get("lead")?.y).toBe(spots.get("b")?.y);
    expect(spots.get("end")?.y).toBe(spots.get("b")?.y);
  });

  it("keeps the line straight through steps that only follow each other", () => {
    const { spots } = layoutOf(
      plan(["lead"], ["a", "lead"], ["b", "a"], ["c", "b"], ["d", "a"], ["end", "c", "d"]),
    );
    expect(spots.get("lead")?.y).toBe(spots.get("a")?.y);
    expect(spots.get("b")?.y).toBe(spots.get("c")?.y);
    expect(spots.get("b")?.y).not.toBe(spots.get("d")?.y);
    expect(spots.get("end")?.y).toBe(spots.get("a")?.y);
  });

  it("leaves no line nearly straight where there is room", () => {
    // Without this the last step stood 9 beside the one before it.
    const { spots } = layoutOf(
      plan(["a"], ["b"], ["c", "a", "b"], ["d", "a"], ["e", "b"], ["f", "c"], ["end", "d", "e", "f"]),
      true,
    );
    const ends = ["c", "f"].map((id) => spots.get(id)?.x);
    expect(ends[0]).toBe(ends[1]);
    expect(ends).toContain(spots.get("end")?.x);
  });

  it("draws a talk from the middle of one card to the middle of the other", () => {
    expect(talkPath(layoutOf(plan(["a"], ["b", "a"])), "a", "b")).toBe("M124 36L448 36");
  });

  it("goes down instead when it is told to", () => {
    const { spots, width } = layoutOf(plan(["lead"], ["a", "lead"]), true);
    expect(spots.get("a")).toMatchObject({ x: 0, y: CARD.height + 60 });
    expect(width).toBe(CARD.width);
  });

  it("turns around two steps when their lines would cross", () => {
    const { spots } = layoutOf(plan(["a"], ["b"], ["x", "b"], ["y", "a"]));
    const isAbove = (one: string, other: string) => (spots.get(one)?.y ?? 0) < (spots.get(other)?.y ?? 0);
    expect(isAbove("a", "b")).toBe(isAbove("y", "x"));
  });

  it("manages without steps, with a step that is not there, and with a circle", () => {
    expect(layoutOf([])).toMatchObject({ width: 0, height: 0, lines: [] });
    expect(layoutOf(plan(["a", "gone"])).lines).toEqual([]);
    const circle = [
      { id: "a", dependencies: ["b"], column: 1, row: 0 },
      { id: "b", dependencies: ["a"], column: 0, row: 0 },
    ];
    expect(layoutOf(circle).lines).toHaveLength(1);
  });

  // Every plan with five steps: which of the pairs (a later step needs an earlier one) are there.
  it.each([false, true])("never lets cards touch or a line run behind one (down: %s)", (isDown) => {
    const pairs = [0, 1, 2, 3, 4].flatMap((to) =>
      Array.from({ length: to }, (_, from) => [from, to] as const),
    );
    for (let bits = 0; bits < 2 ** pairs.length; bits += 1) {
      const there = pairs.filter((_, index) => bits & (1 << index));
      const steps = plan(
        ...[0, 1, 2, 3, 4].map((at): [string, ...string[]] => [
          `${at}`,
          ...there.filter(([, to]) => to === at).map(([from]) => `${from}`),
        ]),
      );
      const { spots, lines, width, height } = layoutOf(steps, isDown);
      expect(lines).toHaveLength(there.length);
      const cards = [...spots].map(([id, spot]) => ({ id, ...spot }));
      const isTouching = cards.some((a) =>
        cards.some(
          (b) => a.id < b.id && Math.abs(a.x - b.x) < CARD.width && Math.abs(a.y - b.y) < CARD.height,
        ),
      );
      const isOutside = cards.some(
        ({ x, y }) => x < 0 || y < 0 || x + CARD.width > width || y + CARD.height > height,
      );
      // The straight pieces of a line are where it passes a column.
      const isBehind = lines.some(({ d }) =>
        [...d.matchAll(/([\d.]+) ([\d.]+)L([\d.]+) ([\d.]+)/g)].some((found) => {
          const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = found.slice(1).map(Number);
          return cards.some(
            ({ x, y }) =>
              x1 < x + CARD.width &&
              x2 > x &&
              y1 < y + CARD.height + 8 &&
              y2 > y - 8 &&
              (isDown || y1 === y2),
          );
        }),
      );
      expect({ there, isTouching, isOutside, isBehind }).toEqual({
        ...{ there, isTouching: false, isOutside: false, isBehind: false },
      });
      expect(lines.flatMap(({ d }) => numbersIn(d)).every(Number.isFinite)).toBe(true);
    }
  });
});

describe("what can be seen of it", () => {
  const room = { width: 1200, height: 800 };

  it("shows the whole plan in the middle, and does not blow up a small one", () => {
    const view = fitView({ width: 400, height: 76 }, room);
    expect(view.zoom).toBe(1.1);
    expect(view.x).toBe(380);
    expect(fitView({ width: 2272, height: 76 }, room)).toMatchObject({ x: 32, zoom: 0.5 });
  });

  it("goes from top to bottom when a long plan could not be read from left to right", () => {
    const steps = (count: number) =>
      plan(
        ...Array.from({ length: count }, (_, i): [string, ...string[]] =>
          i === 0 ? ["0"] : [`${i}`, `${i - 1}`],
        ),
      );
    expect(layoutFor(steps(3), room).height).toBe(CARD.height);
    expect(layoutFor(steps(7), room).width).toBe(CARD.width);
    // Four fit, but a fifth will come.
    expect(layoutFor(steps(4), room).isDown).toBe(false);
    expect(layoutFor(steps(4), room, 1).isDown).toBe(true);
  });

  it("begins with the card it is about when all of the plan would be too small", () => {
    const large = { width: 3000, height: 400 };
    expect(firstView({ width: 1200, height: 400 }, room, { x: 0, y: 0 }).zoom).toBeGreaterThan(0.9);
    expect(firstView(large, room)).toEqual(fitView(large, room));
    const middle = firstView(large, room, { x: 1400, y: 0 });
    expect(middle.zoom).toBe(0.75);
    expect(middle.x + (1400 + CARD.width / 2) * 0.75).toBe(600);
    expect(firstView(large, room, { x: 0, y: 0 }).x).toBe(32); // no empty half on the left
  });

  it("gets larger around the point under the mouse, within limits", () => {
    const point = { x: 300, y: 200 };
    const before = { x: 100, y: 50, zoom: 1 };
    const after = zoomAt(before, 1.5, point);
    expect((point.x - after.x) / after.zoom).toBeCloseTo(point.x - before.x);
    expect((point.y - after.y) / after.zoom).toBeCloseTo(point.y - before.y);
    expect(zoomAt(before, 100, point).zoom).toBe(1.6);
    expect(zoomAt(before, 0.001, point).zoom).toBe(0.35);
  });

  it("cannot be moved out of sight", () => {
    const small = { width: 500, height: 200 };
    const near = { x: 300, y: 100, zoom: 1 };
    expect(keepInSight(near, small, room)).toEqual(near);
    expect(keepInSight({ x: 5000, y: -5000, zoom: 2 }, small, room)).toEqual({ x: 1104, y: -304, zoom: 2 });
  });

  it("moves only as far as a card needs to be seen", () => {
    const view = { x: 0, y: 0, zoom: 1 };
    expect(reveal(view, { x: 100, y: 100 }, room)).toEqual(view);
    expect(reveal(view, { x: 1100, y: 100 }, room).x).toBe(1200 - 32 - 1100 - CARD.width);
    expect(reveal(view, { x: -50, y: 100 }, room).x).toBe(82);
  });
});
