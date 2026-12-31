// The signs of Tessera: every state is a picture of 5 by 5 little tiles. When a state changes, the page keeps
// the tiles and only turns them on and off (draw.js), so one picture turns into the next.
import { escapeHtml } from "./design.js";

const PICTURES = {
  waiting: ["", " xxx", " x x", " xxx", ""],
  working: ["xxxxx", "xxxxx", "xxxxx", "xxxxx", "xxxxx"],
  checking: ["xxxxx", "xxxxx", "xxxxx", "xxxxx", "xxxxx"],
  reviewing: ["xxxxx", "xxxxx", "xxxxx", "xxxxx", "xxxxx"],
  needs: ["xx xx", "xx xx", "xx xx", "xxxxx", "xx xx"], // a full tile with a "!" left out of it
  blocked: ["x   x", " x x", "  x", " x x", "x   x"],
  done: ["", "    x", "   x", "x x", " x"],
  cancelled: ["", "", " xxx", "", ""],
  talk: [" xxx", "xxxxx", "xxxxx", " xxx", " x"],
};

const SIGN_OF = {
  Waiting: "waiting",
  Starting: "working",
  Working: "working",
  Checking: "checking",
  Reviewing: "reviewing",
  "Waiting for approval": "needs",
  Blocked: "blocked",
  Done: "done",
  Cancelled: "cancelled",
};
export const signOf = (state) => SIGN_OF[state] ?? "waiting";

const SIDE = 5;
export const isOn = (sign, x, y) => PICTURES[sign][y]?.[x] === "x";

// `size`: 14, 19 or 24, so that every tile is a whole number of pixels. Without a `label` it says nothing to
// a screen reader: then the words are beside it.
export function tileSign(sign, { size = 14, label = null } = {}) {
  let tiles = "";
  for (let y = 0; y < SIDE; y += 1) {
    for (let x = 0; x < SIDE; x += 1) {
      tiles += `<rect x="${x * 5}" y="${y * 5}" width="4" height="4" class="tile t${(x * 7 + y * 11) % 9} x${x} y${y}${isOn(sign, x, y) ? " is-on" : ""}" />`;
    }
  }
  const says = label === null ? 'aria-hidden="true"' : `role="img" aria-label="${escapeHtml(label)}"`;
  return `<svg ${says} width="${size}" height="${size}" viewBox="0 0 24 24" shape-rendering="crispEdges" class="sign sign-${sign} shrink-0">${tiles}</svg>`;
}

// A plan as a row of tiles, one for each step. `steps`: {id, state, title}.
export const mosaicRow = (steps, action) =>
  `<div class="mosaic-row" role="group" aria-label="The steps of this plan">${steps
    .map(
      ({ id, state, title }) =>
        `<button type="button" data-key="tile-${escapeHtml(id)}" data-action="${action}" data-task-id="${escapeHtml(id)}" aria-label="${escapeHtml(`${title}: ${state}`)}" title="${escapeHtml(title)}" class="mosaic-tile mosaic-${signOf(state)}"></button>`,
    )
    .join("")}</div>`;
