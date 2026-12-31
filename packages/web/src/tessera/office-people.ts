// The figures of the office: where each one is, and how it gets to where its step is now. It knows no page and no
// clock: the time is always given, so that every walk can be tested. Drawn by office.js.
import {
  lengthOf,
  softly,
  spotOf,
  walkAt,
  walkTime,
  wallSpot,
  wayTo,
  type Point,
  type Room,
  type Worker,
} from "./office-rules.ts";

export const LAY_MS = 420; // so long somebody stands before the wall and lays a tile
const ENTER_MS = 320; // between two who come in, so that nobody stands in somebody else

type Leg = {
  way: Point[];
  length: number;
  time: number;
  wait: number;
  begin: number | null; // null: the one before is not over
  isLaying: boolean; // a tile is laid at its end
  isRunning: boolean; // it was on its feet already
};

export type Person = {
  key: string;
  worker: Worker; // its step, as it was last
  desk: number;
  stand: number; // its place before a station, when several are there
  at: Point; // where it is on its way
  aside: Point; // and how far it steps aside there
  target: Point;
  legs: Leg[];
  gone: number; // how far it has come on this leg
  speed: number; // 1, or less behind somebody
  isAway: boolean; // not in the room
  isLaid: boolean; // its tile is on the wall
};

// ---------------------------------------------------------------------------------------------
// Two do not walk through each other
// ---------------------------------------------------------------------------------------------
const NEAR = 0.95;
const ASIDE = 0.45; // as far as there is room for beside every desk

// Where somebody is, and which way it goes. `way`: null for who stands.
export type Walker = { at: Point; way: Point | null };

// How far each one steps aside: away from the side on which the other one is. If that is just before it, each keeps
// to its right, as people do; of two on the same way the second one goes to the left.
export function sideSteps(all: Walker[]): Point[] {
  return all.map(({ at, way }, index) => {
    if (way === null) return { x: 0, y: 0 };
    let [most, side] = [0, 1];
    all.forEach((other, number) => {
      const [x, y] = [other.at.x - at.x, other.at.y - at.y];
      const near = 1 - Math.hypot(x, y) / NEAR;
      if (number === index || near <= most) return;
      const right = y * way.x - x * way.y;
      const isSameWay = other.way !== null && way.x * other.way.x + way.y * other.way.y > 0.3;
      const isLeft = Math.abs(right) > 0.05 ? right > 0 : isSameWay && index > number;
      [most, side] = [near, isLeft ? -1 : 1];
    });
    const far = side * ASIDE * Math.min(1, most * 1.8);
    return { x: -way.y * far || 0, y: way.x * far || 0 };
  });
}

const GAP = 1.15; // between two on the same way
const CLOSE = 0.5;
const SLOWEST = 0.2; // and not 0, so that two can never wait for each other
const along = (way: Point, from: Point, to: Point) => (to.x - from.x) * way.x + (to.y - from.y) * way.y;

// How fast each one goes: slower behind somebody who goes the same way, as in a queue.
export function speeds(all: Walker[]): number[] {
  return all.map(({ at, way }, index) => {
    if (way === null) return 1;
    let speed = 1;
    all.forEach((other, number) => {
      if (number === index || other.way === null || way.x * other.way.x + way.y * other.way.y <= 0.3) return;
      const ahead = along(way, at, other.at);
      const isBeside = Math.abs(ahead) < 0.05 || (ahead > 0 && along(other.way, other.at, at) > 0.05);
      if (isBeside ? index < number : ahead < 0) return;
      const room = (Math.hypot(other.at.x - at.x, other.at.y - at.y) - CLOSE) / (GAP - CLOSE);
      speed = Math.min(speed, Math.max(SLOWEST, room));
    });
    return speed;
  });
}

const AHEAD = 0.1;
function wayOf({ legs, gone }: Person): Point | null {
  const leg = legs[0];
  if (leg === undefined || gone <= 0) return null;
  const [a, b] = [
    walkAt(leg.way, Math.max(0, gone - AHEAD)),
    walkAt(leg.way, Math.min(leg.length, gone + AHEAD)),
  ];
  const far = Math.hypot(b.x - a.x, b.y - a.y);
  return far === 0 ? null : { x: (b.x - a.x) / far, y: (b.y - a.y) / far };
}

const ASIDE_MS = 90; // a step to the side is no jump
const isAside = ({ aside }: Person) => Math.abs(aside.x) + Math.abs(aside.y) > 0.02;

// ---------------------------------------------------------------------------------------------
// Everybody
// ---------------------------------------------------------------------------------------------
export function createPeople() {
  let people = new Map<string, Person>();
  let seated = new Set<string>(); // the keys of those who have a desk
  let laying: { index: number; begin: number }[] = [];
  let doorIsFree = 0;
  let last = 0;

  function comeIn(now: number): number {
    const begin = Math.max(now, doorIsFree);
    doorIsFree = begin + ENTER_MS;
    return begin - now;
  }

  function legTo(room: Room, from: Point, to: Point, more: Partial<Leg>): Leg {
    const way = wayTo(room, from, to);
    const base = { wait: 0, begin: null, isLaying: false, isRunning: false };
    return { way, length: lengthOf(way), time: walkTime(way), ...base, ...more };
  }

  function putAt(person: Person): void {
    const isHome = person.worker.place === "home";
    Object.assign(person, { at: person.target, aside: { x: 0, y: 0 }, legs: [], gone: 0 });
    person.isAway = isHome || person.worker.place === "out";
    if (isHome) person.isLaid = true;
  }

  function send(person: Person, room: Room, now: number): void {
    const { at, target, worker } = person;
    const isRunning = person.legs.length > 0 && person.gone > 0.5;
    const wait = person.isAway ? comeIn(now) : 0;
    const laysFirst = worker.place === "home" && !person.isLaid;
    const wall = wallSpot(person.desk);
    person.legs = laysFirst
      ? [
          legTo(room, at, wall, { wait, isRunning, isLaying: true }),
          legTo(room, wall, target, { wait: LAY_MS }),
        ]
      : [legTo(room, at, target, { wait, isRunning })];
    Object.assign(person, { gone: 0, isAway: false });
  }

  // Who stands before a station already stays where it is. The others take the first place that is free.
  function standsOf(desks: (Worker | null)[]): Map<string, number> {
    const workers = desks.filter((worker) => worker !== null);
    const stands = new Map<string, number>();
    const taken = new Set<string>();
    const take = ({ key, place }: Worker, stand: number) => {
      stands.set(key, stand);
      taken.add(`${place}/${stand}`);
    };
    for (const worker of workers) {
      const known = people.get(worker.key);
      if (known?.worker.place === worker.place) take(worker, known.stand);
    }
    for (const worker of workers) {
      if (stands.has(worker.key)) continue;
      let stand = 0;
      while (taken.has(`${worker.place}/${stand}`)) stand += 1;
      take(worker, stand);
    }
    return stands;
  }

  // After every news. `isAtOnce`: nobody walks, because nobody sees it or the room is another one.
  function place(desks: (Worker | null)[], room: Room, now: number, isAtOnce: boolean): void {
    const next = new Map<string, Person>();
    if (isAtOnce) laying = [];
    const stands = standsOf(desks);
    desks.forEach((worker, desk) => {
      if (worker === null) return;
      const stand = stands.get(worker.key) ?? 0;
      const target = spotOf(room, worker.place, desk, stand);
      const known = people.get(worker.key);
      const isMoved =
        known === undefined || known.worker.place !== worker.place || !isSamePoint(known.target, target);
      const person = known ?? newcomer(worker, desk, room);
      Object.assign(person, { worker, desk, stand, target });
      if (worker.place !== "home") person.isLaid = false; // it was opened again
      next.set(worker.key, person);
      if (isAtOnce || (known === undefined && worker.place === "home")) putAt(person);
      else if (isMoved && !(person.isAway && worker.place === "out")) send(person, room, now);
    });
    // Whose step was given up goes out by the door.
    for (const [key, person] of people) {
      if (next.has(key) || person.isAway || isAtOnce) continue;
      const isLeaving = person.worker.place === "out" && person.legs.length > 0;
      Object.assign(person, { worker: { ...person.worker, place: "out" }, target: room.door });
      if (!isLeaving) send(person, room, now);
      next.set(key, person);
    }
    people = next;
    seated = new Set(desks.flatMap((worker) => (worker === null ? [] : [worker.key])));
  }

  function walk(person: Person, now: number, passed: number): void {
    const leg = person.legs[0];
    if (leg === undefined) return;
    leg.begin ??= now + leg.wait;
    if (now > leg.begin) leg.begin += passed * (1 - person.speed);
    const share = (now - leg.begin) / leg.time;
    if (share < 1) {
      person.gone = softly(share, leg.isRunning && share >= 0) * leg.length;
      person.at = walkAt(leg.way, person.gone);
      return;
    }
    person.at = leg.way.at(-1) ?? person.at;
    person.gone = 0;
    person.legs.shift();
    if (leg.isLaying) {
      person.isLaid = true;
      laying.push({ index: person.desk, begin: now });
    }
    if (person.legs.length === 0) person.isAway = ["home", "out"].includes(person.worker.place);
  }

  const present = () => [...people.values()].filter(({ isAway }) => !isAway);
  const isWalking = () => present().some(({ legs }) => legs.length > 0);

  // One moment on.
  function step(now: number): void {
    const passed = Math.min(100, Math.max(0, now - last));
    last = now;
    for (const person of people.values()) walk(person, now, passed);
    laying = laying.filter(({ begin }) => now < begin + LAY_MS);
    for (const [key, { isAway }] of people) if (isAway && !seated.has(key)) people.delete(key);

    const here = present();
    if (!isWalking() && !here.some(isAside)) return;
    const walkers = here.map((person) => ({ at: person.at, way: wayOf(person) }));
    const [asides, wanted] = [sideSteps(walkers), speeds(walkers)];
    const part = 1 - Math.exp(-passed / ASIDE_MS);
    here.forEach((person, index) => {
      const { x, y } = asides[index]!;
      const { aside, speed } = person;
      person.aside = { x: aside.x + (x - aside.x) * part, y: aside.y + (y - aside.y) * part };
      person.speed = speed + (wanted[index]! - speed) * part;
    });
  }

  return {
    ...{ place, step, present },
    get: (key: string) => people.get(key),
    laying: () => laying,
    isMoving: () => laying.length > 0 || present().some((one) => one.legs.length > 0 || isAside(one)),
    count: () => people.size,
  };
}

const isSamePoint = (a: Point, b: Point) => a.x === b.x && a.y === b.y;

const newcomer = (worker: Worker, desk: number, room: Room): Person => ({
  ...{ key: worker.key, worker, desk, at: room.door, aside: { x: 0, y: 0 }, target: room.door },
  ...{ stand: 0, legs: [], gone: 0, speed: 1, isAway: true, isLaid: false },
});

// It is where it wants to be, and not on its way.
export const isPlaced = ({ legs, isAway }: Person): boolean => legs.length === 0 && !isAway;
