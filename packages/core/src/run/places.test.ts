// The places agents work in, when their number changes while they work.
import { expect, it } from "vitest";
import type { BuildControl } from "./build-task.ts";
import { createPlaces } from "./places.ts";

const newControl = (): BuildControl => ({ stopped: false, stopAgent: () => {}, pauseNow: () => null });

// Jobs that last until the test ends them.
function setUp(max: number) {
  const log: string[] = [];
  const now = { max };
  const places = createPlaces(
    () => now.max,
    () => log.push("free"),
  );
  const ends = new Map<string, () => void>();
  const job = (name: string, control = newControl()) =>
    places.use(control, () => {
      log.push(name);
      return new Promise<string>((resolve) => ends.set(name, () => resolve(name)));
    });
  const end = async (name: string) => {
    ends.get(name)!();
    await settle();
  };
  return { log, now, places, job, end };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

it("with more places those who wait start in order, before anything new", async () => {
  const { log, now, places, job } = setUp(1);
  for (const name of ["a", "b", "c", "d"]) void job(name);
  await settle();
  expect(log).toEqual(["a"]);
  now.max = 3;
  expect(places.full()).toBe(true); // only counts from the next look
  places.look();
  expect(places.tryTake()).toBe(false); // they got all of it
  await settle();
  expect(log).toEqual(["a", "b", "c"]);
  expect(places.used()).toBe(3);
});

it("with fewer places everybody ends their work, and nobody new starts until enough have", async () => {
  const { log, now, places, job, end } = setUp(3);
  for (const name of ["a", "b", "c", "d"]) void job(name);
  await settle();
  now.max = 1;
  places.look();
  expect(places.used()).toBe(3);
  await end("a");
  await end("b");
  expect(log).toEqual(["a", "b", "c"]);
  expect([places.used(), places.full()]).toEqual([1, true]);
  await end("c");
  expect(log).toEqual(["a", "b", "c", "d"]);
  await end("d");
  expect(log).toEqual(["a", "b", "c", "d", "free"]);
  expect(places.used()).toBe(0);
});

it("a stop while waiting takes no place", async () => {
  const { now, places, job, end, log } = setUp(1);
  void job("a");
  const control = newControl();
  const waits = job("b", control);
  control.stopped = true;
  control.stopAgent();
  expect(await waits).toBeUndefined();
  // Stopped just after it got a place: the place comes back.
  const late = newControl();
  const gotOne = job("c", late);
  now.max = 2;
  places.look();
  late.stopped = true;
  late.stopAgent();
  expect(await gotOne).toBeUndefined();
  expect(places.used()).toBe(1);
  await end("a");
  expect(log).toEqual(["a", "free", "free"]);
  expect(places.used()).toBe(0);
});
