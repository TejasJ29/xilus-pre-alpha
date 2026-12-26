// The floor the figures stand on: tiles that are lit around the ones who can work, and dark elsewhere.
import { noise } from "./sprites.ts";

export type FloorTile = { x: number; y: number; colour: string };

const RAMP = ["#2a1c52", "#3f2689", "#5c35c2", "#7a45f5", "#a98bff"];
const EDGE = "#2b2140"; // the unlit first row, so there is a floor even where nobody is ready
const REACH = 22; // tiles to each side of a light
const DEPTH_WEIGHT = 2.6; // the floor is seen from the side, so it gets dark faster downwards

// `lights`: the middle of each light, in tiles from the left. `power`: 0 dark, 1 fully lit.
export function floorTiles(columns: number, rows: number, lights: number[], power: number): FloorTile[] {
  const tiles: FloorTile[] = [];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const nearest = Math.min(Infinity, ...lights.map((at) => Math.hypot(x + 0.5 - at, y * DEPTH_WEIGHT)));
      const light = Math.max(0, 1 - nearest / REACH) * power;
      const grain = noise(x + 3, y + 11);
      if (light > 0 && grain < light * 1.5) {
        const step = Math.floor(light * RAMP.length * (0.65 + 0.45 * noise(x, y)));
        tiles.push({ x, y, colour: RAMP[Math.min(RAMP.length - 1, step)] ?? EDGE });
      } else if (y === 0) tiles.push({ x, y, colour: EDGE });
    }
  }
  return tiles;
}
