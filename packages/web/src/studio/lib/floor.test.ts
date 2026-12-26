import { expect, test } from "vitest";
import { floorTiles } from "./floor.ts";

test("without a light there is only the edge of the floor", () => {
  const tiles = floorTiles(20, 5, [], 1);
  expect(tiles).toHaveLength(20);
  expect(tiles.every(({ y }) => y === 0)).toBe(true);
  expect(floorTiles(20, 5, [10], 0)).toEqual(tiles);
});

test("light falls around the one who can work, and the picture is always the same", () => {
  const tiles = floorTiles(60, 6, [10], 1);
  const deeper = tiles.filter(({ y }) => y > 0);
  expect(deeper.length).toBeGreaterThan(20);
  expect(deeper.every(({ x }) => x < 33)).toBe(true);
  expect(floorTiles(60, 6, [10], 1)).toEqual(tiles);
});
