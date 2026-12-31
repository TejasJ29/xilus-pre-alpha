/* global document, getComputedStyle */
// Paints the office on a canvas. What stands still is painted once into a picture of its own; for each frame only
// that picture, the desks and the figures are put on top of each other. Nothing here decides who is where.
import { mascotRects } from "./design.js";
import { TILE_WIDE, tilePlace, tileRows } from "./office-rules.ts";
import { isOn } from "./tiles.js";
import { isLight } from "./look.ts";

export const HALF = 32; // half the width of a floor tile, in pixels at size 1
const QUARTER = 16;
export const WALL = 92;
const SLAB = 12;
export const MARGIN = { top: WALL + 30, side: 26, bottom: 44 };

// The room at night. A colour has to stand here, not where something is painted: DAY has another one for it.
export const NIGHT = {
  floor: ["#1a1723", "#1e1b29"],
  lit: ["#28204a", "#2e2456"],
  you: ["#2c2418", "#33291a"],
  joint: "#121019",
  slab: ["#171420", "#110f18"],
  wall: ["#221e2d", "#1a1723"],
  rim: "#332e42",
  desk: ["#4b445e", "#37314a", "#2b2738"],
  chief: ["#5b4f86", "#43386b", "#342b56"],
  dark: ["#332e42", "#272333", "#1f1c29"],
  tiles: ["#9479ff", "#b3a0ff", "#6f4df0", "#dad1ff"],
  page: "#0f0e14", // surface
  glass: "#0b0a11",
  outside: ["#6b5a86", "#2a2440"], // the windows of other houses, a few of them still lit
  door: "#08070b",
  leaves: ["#5d8f78", "#3f6655"],
  empty: "#272333", // a place on the wall that waits for its tile
  fresh: "#f4f2f9", // a tile at the moment it is laid
  shine: "#f4f2f9", // the light that goes over the tiles of a plan that is in the project
  lid: { on: ["#5b4f86", "#b3a0ff"], off: ["#3a3449", "#4b445e"] }, // of a laptop, and the sign on it
  lamps: { off: "#2b2738", on: "#5b46b0", line: "#dad1ff" }, // of the machine that runs the checks
  word: "#dad1ff",
  shadow: ["#000000", 0.4],
  amber: "#f2b866",
  rose: "#ff8b94",
  mint: "#86d9b0",
  grey: "#8b859b",
  talk: "#b3a0ff",
};
// The same room by day, for the light look: bright and warm, and under who works the same violet.
export const DAY = {
  floor: ["#ebe5de", "#f1ece6"],
  lit: ["#d8cefc", "#e0d8fe"],
  you: ["#f3dcb2", "#f7e6c6"],
  joint: "#dbd3ca",
  slab: ["#d2cac2", "#c0b7ae"],
  wall: ["#faf8f5", "#efece9"],
  rim: "#d3ccd3",
  desk: ["#d9c3a8", "#c2aa8c", "#ab9377"],
  chief: ["#a996ee", "#8f7bdb", "#7a66c6"],
  dark: ["#d5cfca", "#c0b9b4", "#aca49f"],
  tiles: ["#7758ee", "#a68ffb", "#5f3cda", "#cabdfa"],
  page: "#f4f3fa",
  glass: "#cbe2f6",
  outside: ["#a9c4e0", "#bdd4ea", "#ffffff"], // the houses, near and far, and a cloud
  sun: ["#fffdf6", 0.75], // on the floor; there is none at night
  door: "#b0a7ba",
  leaves: ["#6fb08d", "#4b8f6b"],
  empty: "#dcd7d6",
  fresh: "#ffffff",
  shine: "#b7a3ff", // white would take the tiles off the bright wall
  lid: { on: ["#7f6bd0", "#ffffff"], off: ["#b3abc0", "#d9d3e2"] },
  lamps: { off: "#c4b9b0", on: "#8f7bdb", line: "#ffffff" },
  word: "#5f3cda",
  shadow: ["#4a3f6b", 0.18],
  amber: "#b85f00",
  rose: "#d92a4b",
  mint: "#1f8757",
  grey: "#756f8c",
  talk: "#7758ee",
};
let COLORS = NIGHT;
// The light look of the page is the day. Says whether that has changed: then all has to be painted anew.
export function takeLook() {
  const wanted = isLight() ? DAY : NIGHT;
  if (wanted === COLORS) return false;
  [COLORS, figures] = [wanted, new Map()]; // the figures were painted in the colours of the other look
  return true;
}
export const tileColor = (index) => COLORS.tiles[(index * 7 + (index >> 2)) % COLORS.tiles.length];

// From tiles of the floor to pixels. `z` goes up.
export const projection = ({ left, top, size }) => {
  const at = (x, y, z = 0) => [left + (x - y) * HALF * size, top + (x + y) * QUARTER * size - z * size];
  return Object.assign(at, { size });
};

function face(ctx, color, points) {
  ctx.fillStyle = color;
  ctx.beginPath();
  points.forEach(([x, y], index) => (index === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
  ctx.fill();
}

// A flat piece on the height z: on the floor, on a desk.
const flat = (ctx, to, color, x, y, w, d, z = 0) =>
  face(ctx, color, [to(x, y, z), to(x + w, y, z), to(x + w, y + d, z), to(x, y + d, z)]);
// Upright, along the wall to the right or along the one to the left.
const uprightX = (ctx, to, color, x, y, w, low, high) =>
  face(ctx, color, [to(x, y, low), to(x + w, y, low), to(x + w, y, high), to(x, y, high)]);
const uprightY = (ctx, to, color, x, y, d, low, high) =>
  face(ctx, color, [to(x, y, low), to(x, y + d, low), to(x, y + d, high), to(x, y, high)]);

function box(ctx, to, [top, left, right], x, y, w, d, low, high) {
  uprightX(ctx, to, left, x, y + d, w, low, high);
  uprightY(ctx, to, right, x + w, y, d, low, high);
  flat(ctx, to, top, x, y, w, d, high);
}

// ---------------------------------------------------------------------------------------------
// What stands still
// ---------------------------------------------------------------------------------------------
const isUnder = ({ x, y }, column, row) =>
  Math.abs(column + 0.5 - x) < 1.5 && row + 0.5 > y - 1.5 && row + 0.5 < y + 1;

function floor(ctx, to, room, lit) {
  const { width, depth, stations } = room;
  uprightX(ctx, to, COLORS.slab[0], 0, depth, width, -SLAB, 0);
  uprightY(ctx, to, COLORS.slab[1], width, 0, depth, -SLAB, 0);
  flat(ctx, to, COLORS.joint, 0, 0, width, depth);
  for (let row = 0; row < depth; row += 1) {
    for (let column = 0; column < width; column += 1) {
      const isYours = Math.abs(column + 0.5 - stations.you.x) < 2 && row >= depth - 2;
      const isLit = lit.some((spot) => isUnder(spot, column, row));
      const colors = isYours ? COLORS.you : isLit ? COLORS.lit : COLORS.floor;
      const color = colors[(column * 3 + row * 5) % 7 < 3 ? 1 : 0];
      flat(ctx, to, color, column + 0.03, row + 0.03, 0.94, 0.94);
    }
  }
}

const WINDOW = 2.2;
const windowsOf = (width) => [0.35, 0.65].map((middle) => width * middle - WINDOW / 2);

function nightOutside(ctx, to, from) {
  for (let index = 0; index < 14; index += 1) {
    const [column, line] = [(index * 5) % 9, (index * 3) % 5];
    const color = COLORS.outside[index % 5 === 0 ? 0 : 1];
    uprightX(ctx, to, color, from + 0.15 + column * 0.22, 0, 0.1, 39 + line * 7, 42 + line * 7);
  }
}

// By day the houses themselves are seen. Each piece: [from, wide, low, high, which colour].
const DAY_OUTSIDE = [
  [0.35, 0.5, 35, 52, 1],
  [1.3, 0.45, 35, 56, 1],
  [0, 0.45, 35, 46, 0],
  [0.75, 0.6, 35, 43, 0],
  [1.7, 0.5, 35, 48, 0],
  [0.3, 0.7, 63, 66, 2],
  [0.45, 0.35, 66, 69, 2],
];
function dayOutside(ctx, to, from) {
  for (const [x, wide, low, high, color] of DAY_OUTSIDE)
    uprightX(ctx, to, COLORS.outside[color], from + x, 0, wide, low, high);
}

// The sun comes through the windows and lies on the floor before them, a little aside.
function sunlight(ctx, to, { width }) {
  const [color, strength] = COLORS.sun;
  const wide = WINDOW / 2 - 0.12;
  ctx.globalAlpha = strength;
  for (const from of windowsOf(width))
    for (const x of [from - 0.44, from + WINDOW / 2 - 0.44])
      face(ctx, color, [to(x, 0.9), to(x + wide, 0.9), to(x + wide - 1, 2.9), to(x - 1, 2.9)]);
  ctx.globalAlpha = 1;
}

function walls(ctx, to, { width, depth, door }) {
  uprightX(ctx, to, COLORS.wall[0], 0, 0, width, 0, WALL);
  uprightY(ctx, to, COLORS.wall[1], 0, 0, depth, 0, WALL);
  uprightX(ctx, to, COLORS.rim, 0, 0, width, WALL, WALL + 3);
  uprightY(ctx, to, COLORS.rim, 0, 0, depth, WALL, WALL + 3);
  for (const from of windowsOf(width)) {
    uprightX(ctx, to, COLORS.rim, from - 0.08, 0, WINDOW + 0.16, 32, 80);
    uprightX(ctx, to, COLORS.glass, from, 0, WINDOW, 35, 77);
    (COLORS === DAY ? dayOutside : nightOutside)(ctx, to, from);
    uprightX(ctx, to, COLORS.rim, from + WINDOW / 2 - 0.03, 0, 0.06, 35, 77);
  }
  uprightY(ctx, to, COLORS.rim, 0, door.y - 0.75, 1.5, 0, 70);
  uprightY(ctx, to, COLORS.door, 0, door.y - 0.62, 1.24, 0, 64);
}

const TILE = { high: 22, middle: 48 };
// One place on the wall for each step. `more`: larger on every side, in pixels.
function mosaicTile(ctx, to, index, count, color, more = 0) {
  const { y, row } = tilePlace(index);
  const base = TILE.middle + (tileRows(count) / 2 - 1 - row) * (TILE.high + 3);
  const aside = more / HALF;
  uprightY(ctx, to, color, 0, y - aside, TILE_WIDE + aside * 2, base - more, base + TILE.high + more);
}

function plant(ctx, to, x, y) {
  box(ctx, to, COLORS.dark, x - 0.25, y - 0.25, 0.5, 0.5, 0, 14);
  const [px, py] = to(x, y, 14);
  const unit = 4 * to.size;
  const leaves = ["  x  ", " xxx ", "xx xx", " xxx ", "  x  "];
  leaves.forEach((line, row) => {
    [...line].forEach((mark, column) => {
      if (mark !== "x") return;
      ctx.fillStyle = COLORS.leaves[(row + column) % 3 === 0 ? 0 : 1];
      ctx.fillRect(px + (column - 2.5) * unit, py - (5 - row) * unit, unit, unit);
    });
  });
}

const picture = (width, height) =>
  Object.assign(document.createElement("canvas"), { width: Math.ceil(width), height: Math.ceil(height) });

// `lit`: where somebody works. `laid`: how many steps there are, and which of them are done.
export function paintStill(old, { width, height, to, room, lit, laid }) {
  const canvas = old?.width === width && old.height === height ? old : picture(width, height);
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.fillStyle = COLORS.page;
  ctx.fillRect(0, 0, width, height);
  walls(ctx, to, room);
  floor(ctx, to, room, lit);
  if (COLORS === DAY) sunlight(ctx, to, room);
  laid.forEach((isLaid, index) =>
    mosaicTile(ctx, to, index, laid.length, isLaid ? tileColor(index) : COLORS.empty),
  );
  plant(ctx, to, room.width - 0.6, 0.6);
  plant(ctx, to, 0.6, room.depth - 0.6);
  return canvas;
}

// ---------------------------------------------------------------------------------------------
// Desks and stations
// ---------------------------------------------------------------------------------------------
const HIGH = 19; // of a desk
const WIDE = 1.9;
const DEEP = 0.85;

// A lid seen from behind: who sits there looks at the other side.
function laptop(ctx, to, x, y, isAwake) {
  const [lid, sign] = COLORS.lid[isAwake ? "on" : "off"];
  uprightX(ctx, to, lid, x, y, 0.62, HIGH, HIGH + 15);
  uprightX(ctx, to, sign, x + 0.25, y, 0.12, HIGH + 6, HIGH + 10);
}

function drawDesk(ctx, to, { isAwake, isLead }) {
  const [left, back] = [-WIDE / 2, -DEEP / 2];
  const colors = isLead ? COLORS.chief : isAwake ? COLORS.desk : COLORS.dark;
  for (const [side, row] of [
    [0.05, 0.05],
    [WIDE - 0.17, 0.05],
    [0.05, DEEP - 0.17],
    [WIDE - 0.17, DEEP - 0.17],
  ])
    box(ctx, to, COLORS.dark, left + side, back + row, 0.12, 0.12, 0, HIGH - 4);
  box(ctx, to, colors, left, back, WIDE, DEEP, HIGH - 4, HIGH);
  laptop(ctx, to, left + 0.12, back + 0.34, isAwake);
}

// There are up to 14 desks in each picture, but only three kinds of them. So each kind is painted once.
export function paintDesk(ctx, to, { x, y }, { isAwake = false, isLead = false } = {}) {
  const { size } = to;
  const [half, up, down] = [46, 58, 24].map((far) => Math.ceil(far * size)); // from its middle on the floor
  const drawn = onceFor(size, `desk/${isAwake}/${isLead}`, () => {
    const found = picture(half * 2, up + down);
    drawDesk(found.getContext("2d"), projection({ left: half, top: up, size }), { isAwake, isLead });
    return found;
  });
  const [px, py] = to(x, y);
  ctx.drawImage(drawn, Math.round(px) - half, Math.round(py) - up);
}

// The machine that runs the project's own checks: work goes in, and a line of light goes over it.
export function paintBench(ctx, to, { x, y }, time) {
  box(ctx, to, COLORS.desk, x - 0.95, y - 0.45, 1.9, 0.9, 0, 40);
  const line = time === null ? -1 : Math.floor(time / 130) % 7;
  for (let row = 0; row < 5; row += 1) {
    for (let column = 0; column < 5; column += 1) {
      const color = COLORS.lamps[time === null ? "off" : row === line ? "line" : "on"];
      const low = 30 - row * 6;
      uprightX(ctx, to, color, x - 0.5 + column * 0.2, y + 0.45, 0.16, low, low + 4.6);
    }
  }
}

const PIECES = 8; // how many tiles have room on a desk
const PIECE_MS = 520;
// Somebody at work lays one tile after the other. It says that work goes on, not how much is left.
export function paintPieces(ctx, to, { x, y }, time) {
  const beat = time / PIECE_MS;
  const round = Math.floor(beat) % (PIECES + 3);
  const falling = beat % 1;
  const isLeaving = round >= PIECES + 2;
  for (let index = 0; index < Math.min(round + 1, PIECES); index += 1) {
    const isNew = index === round;
    const drop = isNew ? (1 - Math.min(1, falling * 2.2)) ** 2 * 16 : 0;
    ctx.globalAlpha = isNew ? Math.min(1, falling * 4) : isLeaving ? 1 - falling : 1;
    const [column, row] = [index % 4, Math.floor(index / 4)];
    const [left, back] = [x - WIDE / 2 + 0.86 + column * 0.24, y - DEEP / 2 + 0.2 + row * 0.27];
    flat(ctx, to, tileColor(index), left, back, 0.2, 0.22, HIGH + 1 + drop);
  }
  ctx.globalAlpha = 1;
}

// ---------------------------------------------------------------------------------------------
// The figures
// ---------------------------------------------------------------------------------------------
const PIXEL = 4;
const FIGURE_HIGH = 8 * PIXEL;
let figures = new Map(); // "agent/mood/step", and "desk/…": the pictures, at the size they were painted for
let figureSize = 0;

function onceFor(size, key, paint) {
  if (size !== figureSize) [figures, figureSize] = [new Map(), size];
  const found = figures.get(key) ?? paint();
  figures.set(key, found);
  return found;
}

function drawFigure(agent, mood, step, size) {
  const unit = Math.max(1, Math.round(PIXEL * size)); // whole pixels stay sharp
  const found = picture(9 * unit, 8 * unit);
  const ctx = found.getContext("2d");
  const names = getComputedStyle(document.documentElement);
  for (const { x, y, width, height, color } of mascotRects(agent, mood)) {
    // The legs are the lowest line: when walking one of them is always in the air.
    const isUp = y === 7 && step !== 0 && (x < 4 ? step === 1 : step === 2);
    if (isUp) continue;
    ctx.fillStyle = names.getPropertyValue(color);
    ctx.fillRect(x * unit, y * unit, width * unit, height * unit);
  }
  return found;
}

function shadow(ctx, to, x, y) {
  const [color, strength] = COLORS.shadow;
  ctx.globalAlpha *= strength;
  flat(ctx, to, color, x - 0.27, y - 0.27, 0.54, 0.54);
}

// `walk`: how far it has come, or null. `time`: null when nothing moves.
export function paintFigure(ctx, to, one, time) {
  const { x, y, agent, mood, walk, isSeated, alpha = 1, offset = 0 } = one;
  if (alpha <= 0) return;
  const { size } = to;
  const step = walk === null ? 0 : 1 + (Math.floor(walk * 3.2) % 2);
  const isBusy = time !== null && walk === null && (mood === "working" || mood === "reviewing");
  const hop =
    walk !== null
      ? Math.abs(Math.sin(walk * Math.PI * 1.6)) * 3
      : isBusy
        ? Math.sin(time / 190 + offset) * 1.1 + 1
        : 0;
  const key = `${agent}/${mood}/${step}`;
  const drawn = onceFor(size, key, () => drawFigure(agent, mood, step, size));
  const [px, py] = to(x, y, (isSeated ? 9 : 1) + hop);
  ctx.save();
  ctx.globalAlpha = alpha;
  shadow(ctx, to, x, y);
  ctx.restore();
  ctx.globalAlpha = alpha;
  ctx.drawImage(drawn, Math.round(px - drawn.width / 2), py - drawn.height);
  ctx.globalAlpha = 1;
}

// What a figure holds above its head: the tile it carries, or the sign that calls the user.
export function paintAbove(ctx, to, { x, y, alpha = 1, isSeated, walk }, { sign, color }, time) {
  if (alpha <= 0) return;
  const unit = Math.max(1, Math.round((sign === null ? 2 : 3) * to.size));
  const float = time === null || walk !== null ? 0 : Math.sin(time / 420) * 1.6;
  const [px, py] = to(x, y, (isSeated ? 9 : 1) + FIGURE_HIGH + 5 + float);
  ctx.globalAlpha = alpha;
  ctx.fillStyle = COLORS[color] ?? color;
  const [left, top] = [Math.round(px - 2.5 * unit), py - 5 * unit];
  if (sign === null) ctx.fillRect(left, top, 5 * unit, 5 * unit);
  else
    for (let row = 0; row < 5; row += 1)
      for (let column = 0; column < 5; column += 1)
        if (isOn(sign, column, row)) ctx.fillRect(left + column * unit, top + row * unit, unit, unit);
  ctx.globalAlpha = 1;
}

// A word from one to another: a small tile that flies over.
export function paintWord(ctx, to, from, target, share) {
  const [ax, ay] = to(from.x, from.y, 40);
  const [bx, by] = to(target.x, target.y, 40);
  const high = Math.min(90, 26 + Math.hypot(bx - ax, by - ay) / 5) * Math.sin(share * Math.PI);
  const unit = Math.round(7 * to.size);
  ctx.globalAlpha = Math.min(1, share * 6, (1 - share) * 6);
  ctx.fillStyle = COLORS.word;
  ctx.fillRect(ax + (bx - ax) * share - unit / 2, ay + (by - ay) * share - high - unit / 2, unit, unit);
  ctx.globalAlpha = 1;
}

// The tile that is laid on the wall right now.
export function paintLaying(ctx, to, index, count, share) {
  ctx.globalAlpha = share;
  mosaicTile(ctx, to, index, count, share < 0.6 ? COLORS.fresh : tileColor(index));
  ctx.globalAlpha = 1;
}

// Light on a tile that is on the wall already. `light`: from 0 to 1.
export function paintLight(ctx, to, index, count, light) {
  if (light <= 0) return;
  for (const [more, strong] of [
    [9, 0.1],
    [4, 0.2],
    [0, 1],
  ]) {
    ctx.globalAlpha = light * strong;
    mosaicTile(ctx, to, index, count, COLORS.shine, more);
  }
  ctx.globalAlpha = 1;
}
