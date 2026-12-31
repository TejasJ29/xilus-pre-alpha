/* global document */
// The first page: one question, one box. Above it is a small mosaic that gets a tile for every word that is
// typed, because that is what happens with it: a wish is taken apart into pieces.
import { escapeHtml } from "./design.js";

const COLUMNS = 51; // as wide as the box
const ROWS = 5;

// The sign of Tessera (renderTesseraLogo): it is there from the start, and the tiles grow from it to the right.
const LOGO = ["wwvd", " wv ", "dw v", " fd "];
const logoTile = (x, y) => (LOGO[y]?.[x] ?? " ").trim();

// The sign alone, as large as wanted. Its tiles are laid one after the other when it appears.
export function logoHtml(height) {
  const tiles = LOGO.flatMap((line, y) =>
    [...line].map((mark, x) =>
      mark === " "
        ? ""
        : `<rect x="${x * 13}" y="${y * 13}" width="10" height="10" rx="1.5" class="wish-tile is-logo tone-${mark} x${x} y${y}" />`,
    ),
  );
  return `<svg width="${height}" height="${height}" viewBox="0 0 49 49" class="shrink-0" aria-hidden="true">${tiles.join("")}</svg>`;
}

// From the sign outwards, a little out of order, and the same every time.
const wordTiles = Array.from({ length: COLUMNS * ROWS }, (_, index) => ({
  x: index % COLUMNS,
  y: Math.floor(index / COLUMNS),
}))
  .filter(({ x, y }) => logoTile(x, y) === "")
  .map((tile) => ({
    ...tile,
    far: Math.hypot(tile.x * 0.6, tile.y - 1.5) + (((tile.x * 13 + tile.y * 7) % 10) / 10) * 3.2,
  }))
  .sort((a, b) => a.far - b.far);
const orderOf = new Map(wordTiles.map(({ x, y }, index) => [`${x}/${y}`, index]));

const countWords = (text) => text.split(/\s+/).filter(Boolean).length;

function mosaicHtml() {
  let tiles = "";
  for (let y = 0; y < ROWS; y += 1) {
    for (let x = 0; x < COLUMNS; x += 1) {
      const logo = logoTile(x, y);
      const order = orderOf.get(`${x}/${y}`);
      const look = logo ? `is-logo tone-${logo} x${x} y${y}` : `tone-${(x * 5 + y * 3) % 4}`;
      tiles += `<rect x="${x * 13}" y="${y * 13}" width="10" height="10" rx="1.5" class="wish-tile ${look}" ${order === undefined ? "" : `data-order="${order}"`} />`;
    }
  }
  const [width, height] = [COLUMNS * 13 - 3, ROWS * 13 - 3];
  return `<svg id="wish" class="wish" width="100%" height="${height}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="xMinYMin slice" aria-hidden="true">${tiles}</svg>`;
}

// One tile for each word.
export function fillMosaic(text) {
  const count = countWords(text);
  for (const tile of document.querySelectorAll("#wish [data-order]")) {
    tile.classList.toggle("is-lit", Number(tile.dataset.order) < count);
  }
}

// `team`: {label, names} once one is chosen. `boxHtml`: the message box with all around it.
export function homeHtml({ boxHtml, project, team, canPickTeam, starters, problem, agents }) {
  const teamButton =
    team === null
      ? `<button type="button" data-action="open-team" ${canPickTeam ? "" : "disabled"} class="btn btn-sm btn-quiet"><i data-lucide="users" class="h-3.5 w-3.5"></i>Choose a team</button>`
      : `<button type="button" data-action="open-team" title="${escapeHtml(team.names)}" class="btn btn-sm btn-quiet is-chosen"><i data-lucide="users" class="h-3.5 w-3.5"></i>${escapeHtml(team.label)}</button>`;
  return `
    <div class="home">
      <div class="home-middle">
        ${mosaicHtml()}
        <h1>What should we build?</h1>
        <p class="home-lead">The Lead makes a plan from it, and nothing starts before you say so.</p>
        ${boxHtml}
        <div class="home-under">
          <span class="home-project" title="New chats work on this project"><i data-lucide="folder-git-2" class="h-3.5 w-3.5"></i>${escapeHtml(project)}</span>
          ${teamButton}
          <span class="grow"></span>
          <button type="button" data-action="home-talk" class="btn btn-sm btn-quiet">Just talk instead</button>
        </div>
        ${problem ? `<p role="alert" class="home-problem">${escapeHtml(problem)}</p>` : ""}
        <ul class="home-ideas" aria-label="Examples">${starters
          .map(
            (text, index) =>
              `<li><button type="button" data-action="use-starter" data-starter-index="${index}" class="row"><i data-lucide="arrow-up-right"></i><span>${escapeHtml(text)}</span></button></li>`,
          )
          .join("")}</ul>
        <p id="agents-up-to" class="sr-only">${escapeHtml(agents)}</p>
      </div>
    </div>`;
}
