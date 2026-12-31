import { describe, expect, it } from "vitest";
import { edgePath, pathOf, railOf } from "./rail.ts";

const step = (id: string, ...dependencies: string[]) => ({ id, dependencies, column: 0, row: 0 });
const lanesOf = (steps: ReturnType<typeof step>[]) => Object.fromEntries(railOf(steps).lanes);

describe("the lanes of the steps", () => {
  it("keeps steps that follow each other in one lane", () => {
    expect(lanesOf([step("lead"), step("a", "lead"), step("b", "a"), step("final", "b")])).toEqual({
      lead: 0,
      a: 0,
      b: 0,
      final: 0,
    });
  });

  it("gives steps side by side a lane each and brings them together again", () => {
    const rail = railOf([step("lead"), step("a", "lead"), step("b", "lead"), step("final", "a", "b")]);
    expect(Object.fromEntries(rail.lanes)).toEqual({ lead: 0, a: 0, b: 1, final: 0 });
    expect(rail.count).toBe(2);
    expect(rail.edges).toContainEqual({ from: "lead", to: "b", lane: 1 });
    expect(rail.edges).toContainEqual({ from: "b", to: "final", lane: 1 });
  });

  it("never draws a line through a step that has nothing to do with it", () => {
    const steps = [
      step("lead"),
      step("a", "lead"),
      step("b", "a"),
      step("c", "a"),
      step("d", "lead"),
      step("e", "b", "d"),
      step("final", "c", "e"),
    ];
    const rail = railOf(steps);
    const rows = new Map(rail.order.map((id, index) => [id, index]));
    for (const { from, to, lane } of rail.edges) {
      const between = rail.order.slice((rows.get(from) ?? 0) + 1, rows.get(to));
      expect(between.filter((id) => rail.lanes.get(id) === lane)).toEqual([]);
    }
    expect(new Set(rail.lanes.values()).size).toBeLessThanOrEqual(rail.count);
  });

  // Every plan with four or five steps: which of the pairs (a later step needs an earlier one) are there.
  it.each([4, 5])(
    "never lays two lines on each other that have nothing in common, with %i steps",
    (count) => {
      const pairs = Array.from({ length: count }, (_, to) =>
        Array.from({ length: to }, (_, from) => [from, to] as const),
      ).flat();
      for (let bits = 0; bits < 2 ** pairs.length; bits++) {
        const there = pairs.filter((_, index) => bits & (1 << index));
        const steps = Array.from({ length: count }, (_, at) =>
          step(`${at}`, ...there.filter(([, to]) => to === at).map(([from]) => `${from}`)),
        );
        const { edges, lanes } = railOf(steps);
        expect(edges).toHaveLength(there.length);
        const isMixedUp = edges.some((a) =>
          edges.some(
            (b) =>
              a.lane === b.lane &&
              a.from !== b.from &&
              a.to !== b.to &&
              Number(a.from) < Number(b.to) &&
              Number(b.from) < Number(a.to),
          ),
        );
        const isThroughAStep = edges.some(({ from, to, lane }) =>
          steps.some(
            ({ id }) => Number(from) < Number(id) && Number(id) < Number(to) && lanes.get(id) === lane,
          ),
        );
        expect({ there, isMixedUp, isThroughAStep }).toEqual({
          there,
          isMixedUp: false,
          isThroughAStep: false,
        });
      }
    },
  );

  it("keeps the order of the plan, and sorts one whose steps come before what they need", () => {
    expect(railOf([step("lead"), step("a", "lead"), step("b", "lead")]).order).toEqual(["lead", "a", "b"]);
    const late = { id: "late", dependencies: ["first"], column: 2, row: 0 };
    const first = { id: "first", dependencies: ["lead"], column: 1, row: 0 };
    expect(railOf([step("lead"), late, first]).order).toEqual(["lead", "first", "late"]);
  });

  it("leaves out what a step needs that is not there, and manages without steps", () => {
    expect(railOf([step("a", "gone")]).edges).toEqual([]);
    expect(railOf([]).count).toBe(1);
  });
});

describe("the line from one step to the next", () => {
  it("goes straight down in one lane", () => {
    expect(edgePath({ x: 10, y: 20 }, { x: 10, y: 80 }, 10, 12)).toBe("M10 32V68");
  });

  it("bends closer when the lanes are close together, and never goes backwards", () => {
    expect(edgePath({ x: 13, y: 20 }, { x: 28, y: 80 }, 28, 15)).toBe("M24 20H24Q28 20 28 24V65");
  });

  it("leaves at the side with a round corner, and comes back the same way", () => {
    expect(edgePath({ x: 10, y: 20 }, { x: 30, y: 80 }, 30, 12)).toBe("M22 20H22Q30 20 30 28V68");
    expect(edgePath({ x: 30, y: 20 }, { x: 10, y: 80 }, 30, 12)).toBe("M30 32V72Q30 80 22 80H22");
  });
});

it("finds everything a step builds on and all that builds on it", () => {
  const steps = [step("lead"), step("a", "lead"), step("b", "lead"), step("c", "a"), step("final", "b", "c")];
  expect([...pathOf(steps, "a")].sort()).toEqual(["a", "c", "final", "lead"]);
});
