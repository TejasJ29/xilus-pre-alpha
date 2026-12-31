import { describe, expect, test } from "vitest";
import type { ChatSummary } from "./chat.ts";
import {
  isSameRoom,
  lengthOf,
  MAX_DESKS,
  officeText,
  placeOf,
  plansAtWork,
  plansInMain,
  roomFor,
  seatWorkers,
  softly,
  spotOf,
  tilePlace,
  tileRows,
  walkAt,
  walkTime,
  wallSpot,
  waveLight,
  waveTime,
  wayTo,
  type Place,
} from "./office-rules.ts";
import type { Card, CardState, Run } from "./runs.ts";

const card = (id: string, state: CardState, change: Partial<Card> = {}) =>
  ({ id, state, kind: "task", step: 1, title: id, ...change }) as Card;
const run = (id: string, tasks: Card[], status = "approved") => ({ id, tasks, plan: { status } }) as Run;
const chat = (id: string, planIds: string[], archived = false) =>
  ({ id, planIds, archived }) as unknown as ChatSummary;

describe("who is where", () => {
  test("everybody is where their step is", () => {
    const at = (state: CardState, change: Partial<Card> = {}) => placeOf(card("a", state, change));
    expect(at("Waiting")).toBe("out");
    expect(at("Waiting", { isPaused: true })).toBe("desk");
    expect(at("Starting")).toBe("desk");
    expect(at("Working")).toBe("desk");
    expect(at("Trying again")).toBe("desk");
    expect(at("Blocked")).toBe("desk");
    expect(at("Checking")).toBe("check");
    expect(at("Reviewing", { step: 3 })).toBe("review");
    expect(at("Reviewing", { step: 4 })).toBe("lead");
    expect(at("Waiting for approval")).toBe("you");
    expect(at("Done")).toBe("home");
  });

  test("all plans that go on are in the same office; what is put away or replaced is not", () => {
    const runs = [
      run("p1", [card("a", "Working")]),
      run("p2", [card("b", "Waiting")], "proposed"),
      run("p3", [card("c", "Waiting")], "proposed"),
      run("p4", [card("d", "Blocked")]),
      run("p5", [card("e", "Done")]),
    ];
    const chats = [chat("c1", ["p2", "p3"]), chat("c2", ["p4"], true)];
    expect(plansAtWork(runs, chats).map((one) => [one.run.id, one.chatId])).toEqual([
      ["p1", null],
      ["p3", "c1"],
    ]);
  });

  test("who still works for a chat that was put away can be seen", () => {
    const ids = (state: CardState) => {
      const tasks = [card("a", state), card("b", "Waiting")];
      return plansAtWork([run("p1", tasks)], [chat("c1", ["p1"], true)]).map((one) => one.run.id);
    };
    expect(ids("Reviewing")).toEqual(["p1"]);
    expect(ids("Working")).toEqual(["p1"]);
    expect(ids("Blocked")).toEqual([]);
    expect(ids("Done")).toEqual([]);
  });

  test("when all is done, the newest plan is still there", () => {
    const runs = [run("p1", [card("a", "Done")]), run("p2", [card("b", "Done")])];
    expect(plansAtWork(runs, []).map((one) => one.run.id)).toEqual(["p1"]);
    expect(plansAtWork([], [])).toEqual([]);
  });

  test("whoever has a desk keeps it, and a cancelled step gives it up", () => {
    const first = seatWorkers([
      { run: run("p", [card("a", "Done"), card("b", "Working")]), chatId: null },
    ]).desks;
    expect(first.map((worker) => worker?.key)).toEqual(["p-1", "p-2"]);
    const next = [card("a", "Cancelled"), card("b", "Working"), card("n", "Working")];
    const { desks } = seatWorkers([{ run: run("p", next), chatId: null }], ["p-1", "p-2"]);
    expect(desks.map((worker) => worker?.card.id)).toEqual(["n", "b"]);
  });

  test("a finished plan can stay for a moment beside one that goes on", () => {
    const runs = [run("p1", [card("a", "Working")]), run("p2", [card("b", "Done")])];
    const ids = (stays?: string[]) => plansAtWork(runs, [], stays).map((one) => one.run.id);
    expect(ids()).toEqual(["p1"]);
    expect(ids(["p2"])).toEqual(["p1", "p2"]);
  });

  test("a plan is in the user's project after the last OK", () => {
    const ended = (id: string, state?: string) => {
      const plan = { status: "approved", ...(state ? { final: { state } } : {}) };
      return { id, tasks: [], plan } as unknown as Run;
    };
    const runs = [ended("a", "merged"), ended("b", "waiting_for_ok"), ended("c"), ended("d", "merged")];
    expect(plansInMain(runs)).toEqual(["a", "d"]);
  });

  test("the last step that is given up leaves an empty desk, so that the room stays as it is", () => {
    const steps = (...states: CardState[]) => [
      {
        run: run(
          "p",
          states.map((state, index) => card(`t${index}`, state)),
        ),
        chatId: null,
      },
    ];
    const before = ["p-1", "p-2", "p-3", "p-4"];
    const { desks } = seatWorkers(steps("Working", "Working", "Done", "Cancelled"), before, before.length);
    expect(desks.map((worker) => worker?.key ?? null)).toEqual(["p-1", "p-2", "p-3", null]);
    expect(seatWorkers(steps("Working"), before).desks).toHaveLength(1);
    expect(seatWorkers(steps("Working"), [], 99).desks).toHaveLength(MAX_DESKS);
  });

  test("with too many steps those that need the user and those at work come first", () => {
    const done = Array.from({ length: MAX_DESKS }, (_, index) => card(`d${index}`, "Done"));
    const steps = [...done, card("w", "Working"), card("y", "Waiting for approval")];
    const { desks, left } = seatWorkers([{ run: run("p", steps), chatId: null }]);
    const ids = desks.map((worker) => worker?.card.id);
    expect(ids).toHaveLength(MAX_DESKS);
    expect(ids).toEqual(expect.arrayContaining(["w", "y"]));
    expect(left).toBe(2);
  });

  test("who is stuck or paused is not counted as at work", () => {
    const at = (state: CardState, change: Partial<Card> = {}) => {
      const one = card("a", state, change);
      return { card: one, place: placeOf(one) };
    };
    expect(officeText([at("Working"), at("Checking"), at("Blocked"), at("Done")])).toBe("2 at work");
    expect(officeText([at("Waiting", { isPaused: true }), at("Waiting for approval")])).toBe(
      "Nobody is at work",
    );
  });
});

describe("ways through the office", () => {
  const PLACES: Place[] = ["out", "desk", "check", "review", "lead", "you", "home"];

  test("nobody walks over a desk, for every number of desks", () => {
    for (let count = 1; count <= MAX_DESKS; count += 1) {
      const room = roomFor(count);
      const spots = room.desks.flatMap((_, desk) => PLACES.map((place) => spotOf(room, place, desk)));
      for (const from of spots) {
        for (const to of [...spots.slice(0, PLACES.length), ...spots.slice(-PLACES.length), wallSpot(0)]) {
          const way = wayTo(room, from, to);
          const length = lengthOf(way);
          for (let at = 0; at <= length; at += 0.2) {
            const { x, y } = walkAt(way, at);
            const isOnDesk = room.desks.some(
              (desk) => Math.abs(desk.x - x) < 0.95 && Math.abs(desk.y - y) < 0.45,
            );
            expect(isOnDesk).toBe(false);
            expect(x > 0 && x < room.width && y > 0 && y < room.depth).toBe(true);
          }
        }
      }
    }
  });

  test("a way begins and ends where it should, also from the middle of another one", () => {
    const room = roomFor(8);
    const way = wayTo(room, spotOf(room, "desk", 0), spotOf(room, "you", 0));
    const middle = walkAt(way, lengthOf(way) / 2);
    const back = wayTo(room, middle, spotOf(room, "desk", 5));
    expect(walkAt(back, 0)).toEqual(middle);
    expect(walkAt(back, lengthOf(back))).toEqual(spotOf(room, "desk", 5));
    expect(lengthOf(wayTo(room, middle, middle))).toBeLessThan(BIG_STEP);
  });

  test("one desk or two stand in the middle of the room", () => {
    for (const count of [1, 2]) {
      const { desks, width } = roomFor(count);
      const middle = desks.reduce((sum, { x }) => sum + x, 0) / count;
      expect(middle).toBeCloseTo(width / 2);
    }
  });

  test("one more desk keeps the others where they are, if the room has a place for it", () => {
    expect(isSameRoom(roomFor(4), roomFor(6))).toBe(true);
    expect(isSameRoom(roomFor(3), roomFor(4))).toBe(false); // a second row
    expect(isSameRoom(roomFor(1), roomFor(2))).toBe(false); // the first one moves
    expect(roomFor(6).desks.slice(0, 4)).toEqual(roomFor(4).desks);
  });

  test("however many come to one place, they stay on the floor and none stands in another", () => {
    for (const count of [6, MAX_DESKS]) {
      const room = roomFor(count);
      const stands = Array.from({ length: count }, (_, stand) => stand);
      for (const place of ["check", "review", "lead", "you"] as const) {
        const spots = stands.map((stand) => spotOf(room, place, 0, stand));
        spots.forEach(({ x, y }, index) => {
          expect(x).toBeGreaterThan(0.5);
          expect(x).toBeLessThan(room.width - 0.5);
          for (const other of spots.slice(index + 1))
            expect(Math.hypot(other.x - x, other.y - y)).toBeGreaterThan(0.7);
        });
      }
    }
  });

  test("who only goes a step to the side takes the short way", () => {
    const room = roomFor(4);
    const [from, to] = [spotOf(room, "lead", 0, 0), spotOf(room, "lead", 0, 1)];
    expect(wayTo(room, from, to)).toEqual([from, to]);
    expect(wayTo(room, from, from)).toEqual([from]);
  });

  test("each step has a place on the wall, and one can stand before it", () => {
    const places = Array.from({ length: MAX_DESKS }, (_, index) => tilePlace(index));
    expect(new Set(places.map(({ y, row }) => `${y}/${row}`)).size).toBe(MAX_DESKS);
    expect([1, 4, 5, 12].map(tileRows)).toEqual([1, 1, 2, 3]);
    for (const count of [1, 6, MAX_DESKS]) {
      const room = roomFor(count);
      // Who goes home does not walk through the next one at the wall.
      const back = wayTo(room, wallSpot(3), room.door);
      for (let at = 0.9; at <= lengthOf(back); at += 0.1) {
        const { x, y } = walkAt(back, at);
        expect(Math.hypot(x - wallSpot(2).x, y - wallSpot(2).y)).toBeGreaterThan(0.5);
      }
    }
  });

  test("a light goes over the tiles once, from one corner to the other", () => {
    const tiles = Array.from({ length: MAX_DESKS }, (_, index) => index);
    const end = waveTime(tiles);
    expect(end).toBeLessThan(1500);
    expect(waveTime([])).toBeLessThan(end);
    const brightest = tiles.map((index) => {
      const lights = Array.from({ length: Math.ceil(end) }, (_, passed) => waveLight(index, passed));
      expect(Math.max(...lights)).toBeCloseTo(1, 2);
      expect([waveLight(index, -100), waveLight(index, 0), waveLight(index, end)]).toEqual([0, 0, 0]);
      return lights.indexOf(Math.max(...lights));
    });
    // The one beside it and the one under it come next, together.
    expect(brightest[1]).toBeGreaterThan(brightest[0]!);
    expect(brightest[4]).toBe(brightest[1]);
    expect(brightest[11]).toBe(Math.max(...brightest));
  });

  test("a walk takes neither too long nor no time, and is smooth", () => {
    expect(walkTime([{ x: 0, y: 0 }])).toBe(500);
    expect(
      walkTime([
        { x: 0, y: 0 },
        { x: 99, y: 0 },
      ]),
    ).toBe(3600);
    let before = 0;
    for (let share = 0; share <= 1; share += 0.01) {
      const now = softly(share);
      expect(now).toBeGreaterThanOrEqual(before);
      expect(now - before).toBeLessThan(0.02);
      before = now;
    }
    expect([softly(0), softly(0.5), softly(1)]).toEqual([0, 0.5, 1]);
    // Who only turns does not stop first.
    expect([softly(0, true), softly(1, true)]).toEqual([0, 1]);
    expect(softly(0.05, true)).toBeGreaterThan(softly(0.05) * 3);
  });
});
const BIG_STEP = 3.2; // to the aisle and back
