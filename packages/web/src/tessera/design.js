// The look of Tessera, taken from the design: the logo, the little figures and the row of tiles. It knows
// nothing about the server. Styles are written as data-style, because the page allows no inline styles.

const ACTIVE_STATES = ["Starting", "Working", "Checking", "Reviewing"];

// How the little figure of an agent looks in each state.
export const MOODS = {
  Waiting: "idle",
  Starting: "working",
  Working: "working",
  Checking: "working",
  Reviewing: "reviewing",
  "Waiting for approval": "idle",
  Done: "done",
  Blocked: "blocked",
  Cancelled: "idle",
};

let reducedMotion = false;
export function isReducedMotion() {
  return reducedMotion;
}
export function setReducedMotion(value) {
  reducedMotion = value;
}

export function isActiveState(s) {
  return ACTIVE_STATES.includes(s);
}

export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function renderTesseraLogo(size = 18) {
  return `
    <svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" aria-hidden="true" class="shrink-0">
      <rect x="2" y="2" width="3.5" height="3.5" fill="var(--color-bright)" />
      <rect x="6.5" y="2" width="3.5" height="3.5" fill="var(--color-bright)" />
      <rect x="11" y="2" width="3.5" height="3.5" fill="var(--color-iris)" />
      <rect x="15.5" y="2" width="2.5" height="3.5" fill="var(--tile-far)" />
      <rect x="6.5" y="6.5" width="3.5" height="3.5" fill="var(--color-bright)" />
      <rect x="11" y="6.5" width="3.5" height="3.5" fill="var(--tile-light)" />
      <rect x="2" y="11" width="3.5" height="3.5" fill="var(--tile-far)" />
      <rect x="6.5" y="11" width="3.5" height="3.5" fill="var(--color-bright)" />
      <rect x="15.5" y="11" width="2.5" height="3.5" fill="var(--color-iris)" />
      <rect x="6.5" y="15.5" width="3.5" height="2.5" fill="var(--color-ghost)" />
      <rect x="11" y="15.5" width="3.5" height="2.5" fill="var(--tile-far)" />
    </svg>
  `;
}

const EYES = ["working", "reviewing", "blocked", "done"]; // these moods show in the eyes; all others look calm

// The pixels of a figure, 9 across and 8 down. Their colours are names (tessera.css), so they go along with the look.
function mascotSvg(agent, mood) {
  const palettes = {
    Lead: { body: "--figure-lead", accent: "--color-iris" },
    Claude: { body: "--figure-claude", accent: "--tile-light" },
    Codex: { body: "--figure-codex", accent: "--color-iris" },
    OpenCode: { body: "--figure-opencode", accent: "--color-iris-fill" },
    Reviewer: { body: "--figure-lead", accent: "--tile-amber" },
  };
  const p = palettes[agent] || palettes.Claude;
  const eye = `--eye-${EYES.includes(mood) ? mood : "idle"}`;

  let pixels;

  if (agent === "Lead") {
    pixels = `
      <rect x="2" y="1" width="1" height="1" fill="var(${p.accent})" />
      <rect x="4" y="0" width="1" height="2" fill="var(${p.accent})" />
      <rect x="6" y="1" width="1" height="1" fill="var(${p.accent})" />
      <rect x="2" y="2" width="5" height="1" fill="var(${p.body})" />
      <rect x="1" y="3" width="7" height="3" fill="var(${p.body})" />
      <rect x="2" y="6" width="5" height="1" fill="var(${p.body})" />
      <rect x="2" y="7" width="1" height="1" fill="var(${p.accent})" />
      <rect x="6" y="7" width="1" height="1" fill="var(${p.accent})" />
      <rect x="2" y="4" width="1" height="1" fill="var(${eye})" class="${mood === "working" ? "pixel-blink" : ""}" />
      <rect x="6" y="4" width="1" height="1" fill="var(${eye})" class="${mood === "working" ? "pixel-blink" : ""}" />
      <rect x="4" y="4" width="1" height="1" fill="var(${p.accent})" />
    `;
  } else if (agent === "Claude") {
    pixels = `
      <rect x="4" y="0" width="1" height="1" fill="var(${p.accent})" />
      <rect x="4" y="1" width="1" height="1" fill="var(--figure-foot)" />
      <rect x="2" y="2" width="5" height="1" fill="var(${p.body})" />
      <rect x="1" y="3" width="7" height="3" fill="var(${p.body})" />
      <rect x="2" y="6" width="5" height="1" fill="var(${p.body})" />
      <rect x="2" y="7" width="2" height="1" fill="var(--figure-foot)" />
      <rect x="5" y="7" width="2" height="1" fill="var(--figure-foot)" />
      <rect x="2" y="4" width="2" height="1" fill="var(${eye})" />
      <rect x="5" y="4" width="2" height="1" fill="var(${eye})" />
    `;
  } else if (agent === "Codex") {
    pixels = `
      <rect x="1" y="1" width="1" height="1" fill="var(${p.accent})" />
      <rect x="7" y="1" width="1" height="1" fill="var(${p.accent})" />
      <rect x="1" y="2" width="7" height="4" fill="var(${p.body})" />
      <rect x="2" y="6" width="5" height="1" fill="var(${p.body})" />
      <rect x="1" y="7" width="2" height="1" fill="var(--figure-shoe)" />
      <rect x="6" y="7" width="2" height="1" fill="var(--figure-shoe)" />
      <rect x="2" y="3" width="1" height="2" fill="var(${eye})" />
      <rect x="6" y="3" width="1" height="2" fill="var(${eye})" />
      <rect x="4" y="5" width="1" height="1" fill="var(--figure-shoe)" />
    `;
  } else {
    pixels = `
      <rect x="3" y="1" width="3" height="1" fill="var(${p.accent})" />
      <rect x="2" y="2" width="5" height="1" fill="var(${p.body})" />
      <rect x="1" y="3" width="7" height="2" fill="var(${p.body})" />
      <rect x="2" y="5" width="5" height="2" fill="var(${p.body})" />
      <rect x="2" y="7" width="1" height="1" fill="var(${p.accent})" />
      <rect x="4" y="7" width="1" height="1" fill="var(--figure-foot)" />
      <rect x="6" y="7" width="1" height="1" fill="var(${p.accent})" />
      <rect x="2" y="3" width="1" height="1" fill="var(${eye})" />
      <rect x="4" y="3" width="1" height="1" fill="var(${mood === "reviewing" ? eye : "--figure-nose"})" />
      <rect x="6" y="3" width="1" height="1" fill="var(${eye})" />
    `;
  }

  return pixels;
}

export function renderPixelMascot(agent, mood, size = 34) {
  const pixels = mascotSvg(agent, mood);
  const animClass = isReducedMotion() ? "" : `mascot-${mood}`;
  return `
    <svg width="${size}" height="${Math.round((size * 8) / 9)}" viewBox="0 0 9 8" shape-rendering="crispEdges" class="shrink-0 ${animClass}" aria-hidden="true">${pixels}</svg>
  `;
}

// The same figure for a canvas (office-draw.js), so that there is only one drawing of it. `color`: its name.
export const mascotRects = (agent, mood) =>
  [
    ...mascotSvg(agent, mood).matchAll(
      /x="(\d)" y="(\d)" width="(\d)" height="(\d)" fill="var\((--[\w-]+)\)"/g,
    ),
  ].map(([, x, y, width, height, color]) => ({ x: +x, y: +y, width: +width, height: +height, color }));

export function renderPixelProgressBar(value, segments = 10) {
  const filled = Math.round((Math.max(0, Math.min(100, value)) / 100) * segments);
  const cells = Array.from(
    { length: segments },
    (_, i) => `<span class="${i < filled ? "is-on" : ""}"></span>`,
  );
  return `<div class="tile-bar" role="progressbar" aria-valuenow="${value}" aria-valuemin="0" aria-valuemax="100">${cells.join("")}</div>`;
}

export function renderPixelLoader(label) {
  const order = [0, 1, 2, 5, 8, 7, 6, 3, 4];
  const cells = Array.from({ length: 9 })
    .map((_, idx) => {
      const delayIdx = order.indexOf(idx);
      const style = isReducedMotion()
        ? `opacity:${idx % 2 === 0 ? 0.9 : 0.3}`
        : `animation:pixelPulse 900ms steps(2, end) infinite;animation-delay:${delayIdx * 80}ms`;
      return `<span class="h-2.5 w-2.5 bg-iris-fill" data-style="${style}"></span>`;
    })
    .join("");

  return `
    <div class="flex flex-col items-center justify-center gap-3">
      <div class="grid grid-cols-3 gap-[3px]" aria-hidden="true">${cells}</div>
      <span class="font-mono text-ui text-soft">${escapeHtml(label)}</span>
    </div>
  `;
}

// Many reasons of the server begin small, because they also stand after a colon: "the project's checks failed".
// Only words that surely are no name of a file or a command.
export const asStart = (text) =>
  text.replace(/^(?:the|this|its?|your|an?|no)(?= )/, (word) => word[0].toUpperCase() + word.slice(1));
