import { describe, expect, test } from "vitest";
import { createPeople, isPlaced, LAY_MS, sideSteps, speeds, type Person } from "./office-people.ts";
import {
  placeOf,
  roomFor,
  seatWorkers,
  spotOf,
  walkAt,
  wallSpot,
  type Point,
  type Room,
  type Worker,
} from "./office-rules.ts";
import type { Card, CardState, Run } from "./runs.ts";

const FRAME = 16;
const FASTEST = 0.2; // tiles in one picture: on the longest way, and with a step to the side

const worker = (number: number, state: CardState, step = 1): Worker => {
  const card = { id: `t${number}`, state, step, kind: "task", title: `t${number}` } as Card;
  return { key: `p-${number}`, card, run: { id: "p" } as Run, chatId: null, place: placeOf(card) };
};
const steps = (...states: CardState[]) => states.map((state, index) => worker(index + 1, state));

// Lets the time go on picture by picture. `see` gets everybody who is in the room.
function live(
  people: ReturnType<typeof createPeople>,
  from: number,
  ms: number,
  see?: (all: Person[]) => void,
) {
  let now = from;
  for (; now < from + ms; now += FRAME) {
    people.step(now);
    see?.(people.present());
  }
  return now;
}
const seenAt = ({ at, aside }: Pick<Person, "at" | "aside">): Point => ({
  x: at.x + aside.x,
  y: at.y + aside.y,
});
const farFrom = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

describe("walking", () => {
  const room = roomFor(4);

  test("at the first look everybody is where their step is", () => {
    const people = createPeople();
    people.place(steps("Working", "Checking", "Done", "Waiting"), room, 0, true);
    expect(people.isMoving()).toBe(false);
    expect(people.present().map(({ key, at }) => [key, at])).toEqual([
      ["p-1", spotOf(room, "desk", 0)],
      ["p-2", spotOf(room, "check", 1)],
    ]);
    expect(people.get("p-3")).toMatchObject({ isAway: true, isLaid: true });
  });

  test("who begins comes in by the door, one after the other", () => {
    const people = createPeople();
    people.place(steps("Waiting", "Waiting", "Waiting"), room, 0, true);
    people.place(steps("Working", "Working", "Working"), room, 0, false);
    const starts = new Map<string, number>();
    let now = 0;
    live(people, 0, 6000, (all) => {
      for (const one of all)
        if (farFrom(one.at, room.door) > 0.1 && !starts.has(one.key)) starts.set(one.key, now);
      now += FRAME;
    });
    const [a = 0, b = 0, c = 0] = [...starts.values()];
    expect(b - a).toBeGreaterThan(250);
    expect(c - b).toBeGreaterThan(250);
    expect(people.present().every(isPlaced)).toBe(true);
    expect(people.present().map(({ at }) => at)).toEqual([0, 1, 2].map((desk) => spotOf(room, "desk", desk)));
  });

  test("a new step that begins at once also comes in, and one that is done already does not", () => {
    const people = createPeople();
    people.place(steps("Working"), room, 0, true);
    people.place(steps("Working", "Starting", "Done"), room, 0, false);
    expect(people.get("p-2")).toMatchObject({ isAway: false, at: room.door });
    expect(people.get("p-3")).toMatchObject({ isAway: true, isLaid: true, legs: [] });
  });

  test("a finished step lays its tile, goes home, and then nothing moves any more", () => {
    const people = createPeople();
    people.place(steps("Working"), room, 0, true);
    people.place(steps("Done"), room, 0, false);
    let laidAt: Point | null = null;
    let from = live(people, 0, 1);
    while (people.isMoving() && from < 20_000) {
      from = live(people, from, 1);
      if (people.laying().length > 0) laidAt ??= people.get("p-1")!.at;
    }
    expect(laidAt).toEqual(wallSpot(0));
    expect(people.get("p-1")).toMatchObject({ isLaid: true, isAway: true });
    expect(from).toBeLessThan(7200 + LAY_MS + 100);
    expect(people.present()).toEqual([]);
  });

  test("a step that is given up during a walk: its figure goes out and is forgotten", () => {
    const people = createPeople();
    people.place(steps("Working", "Working"), room, 0, true);
    people.place(steps("Working", "Checking"), room, 0, false);
    let now = live(people, 0, 700);
    const before = seenAt(people.get("p-2")!);
    people.place([worker(1, "Working"), null], room, now, false);
    // News that change nothing do not begin its way out anew.
    now = live(people, now, 100);
    const legs = people.get("p-2")!.legs;
    people.place([worker(1, "Working"), null], room, now, false);
    expect(people.get("p-2")!.legs).toBe(legs);
    expect(farFrom(seenAt(people.get("p-2")!), before)).toBeLessThan(100 * 0.01);
    let last = wallSpot(0);
    live(people, now, 5000, (all) => (last = all.find(({ key }) => key === "p-2")?.at ?? last));
    expect(farFrom(last, room.door)).toBeLessThan(0.2);
    expect(people.count()).toBe(1);
  });

  test("when nobody looks, everybody is at the new place at once", () => {
    const people = createPeople();
    people.place(steps("Working", "Working"), room, 0, true);
    people.place(steps("Checking", "Done"), room, 0, false);
    live(people, 0, 500);
    people.place(steps("Reviewing", "Done"), room, 500, true); // another page, or a hidden window
    expect(people.isMoving()).toBe(false);
    expect(people.present().map(({ at }) => at)).toEqual([spotOf(room, "review", 0)]);
    expect(people.get("p-2")).toMatchObject({ isAway: true, isLaid: true });
  });

  test("who stands at a place stays there when another one comes or goes", () => {
    const people = createPeople();
    people.place(steps("Checking", "Checking", "Working"), room, 0, true);
    const stands = () => ["p-1", "p-2", "p-3"].map((key) => people.get(key)!.target);
    const [first, second] = stands();
    expect(first).toEqual(spotOf(room, "check", 0, 0));
    expect(second).toEqual(spotOf(room, "check", 1, 1));
    people.place(steps("Reviewing", "Checking", "Checking"), room, 0, false);
    live(people, 0, 6000, () => expect(people.get("p-2")!.at).toEqual(second));
    expect(stands()[2]).toEqual(first); // the place that got free
  });
});

describe("nobody walks through somebody else", () => {
  const at = (x: number, y: number): Point => ({ x, y });
  // How near two come to each other who walk from one point to another at the same time.
  function meet(...ways: [Point, Point][]): number {
    let nearest = Infinity;
    for (let gone = 0; gone <= 6; gone += 0.05) {
      const all = ways.map(([a, b]) => ({
        at: walkAt([a, b], gone),
        way: { x: (b.x - a.x) / farFrom(a, b), y: (b.y - a.y) / farFrom(a, b) },
      }));
      const [one, other] = sideSteps(all).map((aside, index) => seenAt({ at: all[index]!.at, aside }));
      nearest = Math.min(nearest, farFrom(one!, other!));
    }
    return nearest;
  }

  test("two who meet pass each other, and so do two whose ways cross", () => {
    expect(meet([at(0, 0), at(6, 0)], [at(6, 0), at(0, 0)])).toBeGreaterThan(0.6);
    expect(meet([at(0, 0), at(6, 0)], [at(6, 0.5), at(0, 0.5)])).toBeGreaterThan(0.6);
    expect(meet([at(0, 3), at(6, 3)], [at(3, 0), at(3, 6)])).toBeGreaterThan(0.45);
  });

  test("two on the same way walk beside each other", () => {
    expect(meet([at(0, 0), at(6, 0)], [at(0, 0), at(6, 0)])).toBeGreaterThan(0.6);
  });

  test("on the same way the one behind goes slower, and never stops", () => {
    const way = at(1, 0);
    const walker = (x: number, y = 0) => ({ at: at(x, y), way });
    expect(speeds([walker(0), walker(2)])).toEqual([1, 1]);
    const [behind, ahead] = speeds([walker(0), walker(0.8)]);
    expect(ahead).toBe(1);
    expect(behind).toBeGreaterThan(0.2);
    expect(behind).toBeLessThan(0.7);
    // Beside each other: only one of them waits, whoever is asked first.
    expect(speeds([walker(1), walker(1, 0.3)])).toEqual([1, 0.2]);
    // Nobody waits for who stands or comes from the other side.
    expect(speeds([walker(0), { at: at(0.6, 0), way: null }])).toEqual([1, 1]);
    expect(speeds([walker(0), { at: at(0.6, 0), way: at(-1, 0) }])).toEqual([1, 1]);
  });

  test("four who go to the same places at the same moment keep apart on all of the way", () => {
    const wide = roomFor(8);
    const people = createPeople();
    const all = (state: CardState, step: number) =>
      Array.from({ length: 8 }, (_, index) =>
        index < 4 ? worker(index + 1, state, step) : worker(index + 1, "Working"),
      );
    people.place(all("Working", 1), wide, 0, true);
    let [now, nearest] = [0, Infinity];
    const see = (here: Person[]) => {
      const spots = here.filter((one) => farFrom(one.at, wide.door) > 1).map(seenAt);
      spots.forEach((spot, index) => {
        for (const other of spots.slice(index + 1)) nearest = Math.min(nearest, farFrom(spot, other));
      });
    };
    for (const [state, step] of [
      ["Checking", 2],
      ["Reviewing", 3],
      ["Reviewing", 4],
      ["Done", 5],
    ] as [CardState, number][]) {
      people.place(all(state, step), wide, now, false);
      now = live(people, now, 9000, see);
    }
    expect(nearest).toBeGreaterThan(0.45);
    expect(people.count()).toBe(8);
    expect(people.present()).toHaveLength(4);
  });

  test("who stands stays, and who walks alone needs no step aside", () => {
    const walker = { at: at(1, 1), way: at(1, 0) };
    const steps = (other: Point) => sideSteps([walker, { at: other, way: null }]);
    expect(steps(at(3, 1))).toEqual([at(0, 0), at(0, 0)]);
    const [walks, stands] = steps(at(1.2, 1.1));
    expect(walks!.y).toBeLessThan(-0.3); // the other one is on its right
    expect(stands).toEqual(at(0, 0));
  });
});

describe("a long day", () => {
  const STATES: [CardState, number][] = [
    ["Waiting", 0],
    ["Starting", 0],
    ["Working", 1],
    ["Checking", 2],
    ["Reviewing", 3],
    ["Reviewing", 4], // with the Lead
    ["Waiting for approval", 4],
    ["Blocked", 0],
    ["Cancelled", 0],
    ["Done", 5],
  ];
  // The same numbers each time, so that a failure can be looked at.
  const dice = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

  // Three minutes in which something else happens to one of twelve steps every `pace` ms.
  function day(pace: number) {
    const next = dice(7);
    const states = new Map<number, [CardState, number]>();
    const people = createPeople();
    let desks: (Worker | null)[] = [];
    let now = 0;
    let before = new Map<string, Point>();
    const found = { pairs: 0, tooNear: 0, jumps: 0, outside: 0, most: 0 };
    const see = (room: Room) => (all: Person[]) => {
      const spots = new Map(all.map((one) => [one.key, seenAt(one)]));
      const walkers = all.filter((one) => !isPlaced(one) && farFrom(one.at, room.door) > 0.6);
      walkers.forEach(({ key }, index) => {
        for (const other of walkers.slice(index + 1)) {
          found.pairs += 1;
          if (farFrom(spots.get(key)!, spots.get(other.key)!) < 0.3) found.tooNear += 1;
        }
      });
      for (const [key, spot] of spots) {
        if (farFrom(spot, before.get(key) ?? spot) > FASTEST) found.jumps += 1;
        const isInside = spot.x > -0.1 && spot.x < room.width && spot.y > 0 && spot.y < room.depth;
        if (!isInside) found.outside += 1;
      }
      before = spots;
      found.most = Math.max(found.most, people.count());
    };
    while (now < 180_000) {
      states.set(Math.floor(next() * 12), STATES[Math.floor(next() * STATES.length)]!);
      const tasks = Array.from({ length: 12 }, (_, index) => {
        const [state, step] = states.get(index) ?? ["Waiting", 0];
        return { id: `t${index}`, state, step, kind: "task", title: "t" } as Card;
      });
      const run = { id: "p", tasks } as Run;
      const keys = desks.map((one) => one?.key ?? null);
      ({ desks } = seatWorkers([{ run, chatId: null }], keys, desks.length));
      const room = roomFor(desks.length);
      people.place(desks, room, now, now === 0);
      now = live(people, now, pace, see(room));
    }
    live(people, now, 20_000);
    return { ...found, people };
  }

  test.each([400, 2500])("something new every %d ms: nobody jumps, and nobody is kept for ever", (pace) => {
    const { people, ...found } = day(pace);
    expect(found).toMatchObject({ jumps: 0, outside: 0 });
    expect(found.pairs).toBeGreaterThan(1000);
    expect(found.tooNear / found.pairs).toBeLessThan(0.001);
    expect(found.most).toBeLessThanOrEqual(24);
    expect(people.isMoving()).toBe(false);
    expect(people.count()).toBeLessThanOrEqual(12);
  });
});
