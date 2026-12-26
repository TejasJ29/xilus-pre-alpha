/* global document, window, requestAnimationFrame, cancelAnimationFrame, performance */
// The look of Tessera, taken from the design: colours, little figures, pixel effects. It knows nothing
// about the server. Styles are written as data-style, because the page allows no inline styles.

const ACTIVE_STATES = ["Starting", "Working", "Checking", "Reviewing"];

export const NODE_WIDTH = 288;

export const NODE_HEIGHT = 240; // room for three lines of text and one row of buttons

export const COL_GAP = 92;

export const ROW_GAP = 64; // a stuck card needs a second row for its buttons and is higher than the others

export const CANVAS_ORIGIN_X = 64;

export const CANVAS_ORIGIN_Y = 72;

export const STATE_META = {
  Waiting: {
    label: "Waiting",
    shortLabel: "Queued",
    icon: "clock",
    textClass: "text-[#A1A1AA]",
    bgClass: "bg-[#18181B]",
    borderClass: "border-[#27272A]",
    mascotMood: "idle",
  },
  Starting: {
    label: "Starting",
    shortLabel: "Starting",
    icon: "loader-2",
    textClass: "text-[#C4B5FD]",
    bgClass: "bg-[#8B5CF6]/10",
    borderClass: "border-[#8B5CF6]/30",
    mascotMood: "working",
  },
  Working: {
    label: "Working",
    shortLabel: "Working",
    icon: "terminal",
    textClass: "text-[#A78BFA]",
    bgClass: "bg-[#8B5CF6]/15",
    borderClass: "border-[#8B5CF6]/45",
    mascotMood: "working",
  },
  Checking: {
    label: "Checking",
    shortLabel: "Checking",
    icon: "activity",
    textClass: "text-[#DDD6FE]",
    bgClass: "bg-[#8B5CF6]/12",
    borderClass: "border-[#8B5CF6]/35",
    mascotMood: "working",
  },
  Reviewing: {
    label: "Reviewing",
    shortLabel: "Reviewing",
    icon: "eye",
    textClass: "text-[#E4E4E7]",
    bgClass: "bg-[#27272A]/80",
    borderClass: "border-[#8B5CF6]/40",
    mascotMood: "reviewing",
  },
  "Waiting for approval": {
    label: "Waiting for approval",
    shortLabel: "Needs me",
    icon: "shield-alert",
    textClass: "text-[#FBBF24]",
    bgClass: "bg-[#F59E0B]/10",
    borderClass: "border-[#F59E0B]/30",
    mascotMood: "idle",
  },
  Done: {
    label: "Done",
    shortLabel: "Done",
    icon: "check-circle-2",
    textClass: "text-[#4ADE80]",
    bgClass: "bg-[#22C55E]/10",
    borderClass: "border-[#22C55E]/25",
    mascotMood: "done",
  },
  Blocked: {
    label: "Blocked",
    shortLabel: "Blocked",
    icon: "alert-triangle",
    textClass: "text-[#F87171]",
    bgClass: "bg-[#EF4444]/10",
    borderClass: "border-[#EF4444]/30",
    mascotMood: "blocked",
  },
  Cancelled: {
    label: "Cancelled",
    shortLabel: "Cancelled",
    icon: "x-circle",
    textClass: "text-[#71717A]",
    bgClass: "bg-[#141416]",
    borderClass: "border-[#27272A]",
    mascotMood: "idle",
  },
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

export function getNodePosition(task) {
  return {
    x: CANVAS_ORIGIN_X + task.column * (NODE_WIDTH + COL_GAP),
    y: CANVAS_ORIGIN_Y + task.row * (NODE_HEIGHT + ROW_GAP),
  };
}

const pixelWaveRegistry = new Map();

let pixelWaveRafId = 0;

function hash2D(x, y) {
  let n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

export function syncPixelWaveCanvases() {
  const canvases = document.querySelectorAll("canvas[data-pixel-wave]");
  const activeIds = new Set();

  canvases.forEach((canvas) => {
    const id = canvas.dataset.pixelWave;
    const targetOn = canvas.dataset.waveOn === "true";
    const intensity = parseFloat(canvas.dataset.waveIntensity || "1");
    const origin = canvas.dataset.waveOrigin || "right";
    activeIds.add(id);

    let entry = pixelWaveRegistry.get(id);
    if (!entry) {
      entry = {
        progress: targetOn ? 1 : 0,
        target: targetOn ? 1 : 0,
        intensity,
        origin,
        canvas,
      };
      pixelWaveRegistry.set(id, entry);
    } else {
      entry.canvas = canvas;
      entry.target = targetOn ? 1 : 0;
      entry.intensity = intensity;
      entry.origin = origin;
    }
  });

  // Prune detached entries only if not kept for transition memory
  pixelWaveRegistry.forEach((entry, id) => {
    if (!activeIds.has(id)) {
      entry.canvas = null;
    }
  });

  startPixelWaveLoop();
}

function startPixelWaveLoop() {
  if (pixelWaveRafId) return;
  let lastTime = performance.now();

  function frame(now) {
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;
    const reduced = isReducedMotion();
    const t = now * 0.001;
    let needsNextFrame = false;

    pixelWaveRegistry.forEach((entry) => {
      const canvas = entry.canvas;
      if (!canvas || !canvas.isConnected) return;

      // Smoothly ease progress toward target (0 or 1)
      if (reduced) {
        entry.progress = entry.target;
      } else {
        const speed = entry.target > entry.progress ? 3.8 : 4.8;
        const diff = entry.target - entry.progress;
        if (Math.abs(diff) > 0.004) {
          entry.progress += diff * Math.min(1, dt * speed * 2.4);
          needsNextFrame = true;
        } else {
          entry.progress = entry.target;
        }
      }

      if (entry.progress > 0.01 && !reduced) {
        needsNextFrame = true;
      }

      const parent = canvas.parentElement;
      if (!parent) return;
      const w = parent.clientWidth;
      const h = parent.clientHeight;
      if (w === 0 || h === 0) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        canvas.style.width = w + "px";
        canvas.style.height = h + "px";
      }

      const ctx = canvas.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      if (entry.progress <= 0.01) return;

      const px = 5;
      const gap = 1;
      const step = px + gap;
      const cols = Math.ceil(w / step);
      const rows = Math.ceil(h / step);

      // Wave origin (from toggle switch on right, or full top)
      const originX = entry.origin === "right" ? w - 34 : w * 0.5;
      const originY = h * 0.5;
      const maxDist = Math.hypot(Math.max(originX, w - originX), h) + 28;
      const waveRadius = entry.progress * maxDist;

      // Deep purple ambient backdrop wash
      const bgAlpha = 0.24 * entry.progress * entry.intensity;
      ctx.fillStyle = `rgba(46, 16, 101, ${bgAlpha.toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);

      // Purple pixel palette (crisp squares matching the Ultracode video)
      const colors = [
        [46, 16, 101], // #2E1065 deep violet
        [76, 29, 149], // #4C1D95 dark purple
        [109, 40, 217], // #6D28D9 rich purple
        [139, 92, 246], // #8B5CF6 signature accent
        [167, 139, 250], // #A78BFA bright lavender
        [196, 181, 253], // #C4B5FD highlight pixel
      ];

      for (let r = 0; r < rows; r++) {
        const cy = r * step + px * 0.5;
        for (let c = 0; c < cols; c++) {
          const cx = c * step + px * 0.5;
          const dist = Math.hypot(cx - originX, cy - originY);

          // Add organic dithered noise to the wave front
          const cellRand = hash2D(c, r);
          const ditheredDist = dist + (cellRand - 0.5) * 34;
          if (ditheredDist > waveRadius) continue;

          // Edge fade right along the expanding wave front
          const frontFade = Math.min(1, (waveRadius - ditheredDist) / 28);

          // Organic shimmering pulse per square
          const phase = cellRand * Math.PI * 2;
          const freq = 1.4 + hash2D(c + 19, r + 7) * 2.2;
          const shimmer = reduced ? 0.55 : 0.5 + 0.5 * Math.sin(t * freq + phase);

          // Higher brightness density toward the right (toggle) & scattered clusters
          const rightBias = entry.origin === "right" ? 0.45 + 0.55 * (cx / Math.max(1, w)) : 0.7;
          const cluster = 0.5 + 0.5 * Math.sin(c * 0.45 + r * 0.65);
          const energy = (shimmer * 0.55 + cellRand * 0.3 + cluster * 0.15) * rightBias;

          // Leave some dark negative-space cells so the pixel mosaic breathes
          if (energy < 0.24) continue;

          const colorIdx = Math.min(colors.length - 1, Math.floor(((energy - 0.24) / 0.76) * colors.length));
          const [R, G, B] = colors[colorIdx];
          const alpha = Math.min(0.92, (0.28 + energy * 0.68) * frontFade * entry.intensity);

          ctx.fillStyle = `rgba(${R}, ${G}, ${B}, ${alpha.toFixed(3)})`;
          ctx.fillRect(c * step, r * step, px, px);
        }
      }
    });

    if (needsNextFrame) {
      pixelWaveRafId = requestAnimationFrame(frame);
    } else {
      pixelWaveRafId = 0;
    }
  }

  pixelWaveRafId = requestAnimationFrame(frame);
}

export function renderTesseraLogo(size = 18) {
  return `
    <svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" aria-hidden="true" class="shrink-0">
      <rect x="2" y="2" width="3.5" height="3.5" fill="#F4F4F5" />
      <rect x="6.5" y="2" width="3.5" height="3.5" fill="#F4F4F5" />
      <rect x="11" y="2" width="3.5" height="3.5" fill="#8B5CF6" />
      <rect x="15.5" y="2" width="2.5" height="3.5" fill="#3F3F46" />
      <rect x="6.5" y="6.5" width="3.5" height="3.5" fill="#F4F4F5" />
      <rect x="11" y="6.5" width="3.5" height="3.5" fill="#A78BFA" />
      <rect x="2" y="11" width="3.5" height="3.5" fill="#3F3F46" />
      <rect x="6.5" y="11" width="3.5" height="3.5" fill="#F4F4F5" />
      <rect x="15.5" y="11" width="2.5" height="3.5" fill="#8B5CF6" />
      <rect x="6.5" y="15.5" width="3.5" height="2.5" fill="#71717A" />
      <rect x="11" y="15.5" width="3.5" height="2.5" fill="#3F3F46" />
    </svg>
  `;
}

export function renderPixelMascot(agent, mood, size = 34) {
  const palettes = {
    Lead: { body: "#E4E4E7", accent: "#8B5CF6", eye: "#0A0A0B" },
    Claude: { body: "#D4D4D8", accent: "#A78BFA", eye: "#0A0A0B" },
    Codex: { body: "#A1A1AA", accent: "#8B5CF6", eye: "#0A0A0B" },
    OpenCode: { body: "#C4C4CC", accent: "#7C3AED", eye: "#0A0A0B" },
    Reviewer: { body: "#E4E4E7", accent: "#F59E0B", eye: "#0A0A0B" },
  };
  const p = palettes[agent] || palettes.Claude;
  const eyeColor =
    mood === "blocked"
      ? "#EF4444"
      : mood === "done"
        ? "#22C55E"
        : mood === "working"
          ? "#8B5CF6"
          : mood === "reviewing"
            ? "#A78BFA"
            : p.eye;

  const animClass = isReducedMotion() ? "" : `mascot-${mood}`;
  let pixels;

  if (agent === "Lead") {
    pixels = `
      <rect x="2" y="1" width="1" height="1" fill="${p.accent}" />
      <rect x="4" y="0" width="1" height="2" fill="${p.accent}" />
      <rect x="6" y="1" width="1" height="1" fill="${p.accent}" />
      <rect x="2" y="2" width="5" height="1" fill="${p.body}" />
      <rect x="1" y="3" width="7" height="3" fill="${p.body}" />
      <rect x="2" y="6" width="5" height="1" fill="${p.body}" />
      <rect x="2" y="7" width="1" height="1" fill="${p.accent}" />
      <rect x="6" y="7" width="1" height="1" fill="${p.accent}" />
      <rect x="2" y="4" width="1" height="1" fill="${eyeColor}" class="${mood === "working" ? "pixel-blink" : ""}" />
      <rect x="6" y="4" width="1" height="1" fill="${eyeColor}" class="${mood === "working" ? "pixel-blink" : ""}" />
      <rect x="4" y="4" width="1" height="1" fill="${p.accent}" />
    `;
  } else if (agent === "Claude") {
    pixels = `
      <rect x="4" y="0" width="1" height="1" fill="${mood === "working" ? "#A78BFA" : p.accent}" />
      <rect x="4" y="1" width="1" height="1" fill="#52525B" />
      <rect x="2" y="2" width="5" height="1" fill="${p.body}" />
      <rect x="1" y="3" width="7" height="3" fill="${p.body}" />
      <rect x="2" y="6" width="5" height="1" fill="${p.body}" />
      <rect x="2" y="7" width="2" height="1" fill="#52525B" />
      <rect x="5" y="7" width="2" height="1" fill="#52525B" />
      <rect x="2" y="4" width="2" height="1" fill="${eyeColor}" />
      <rect x="5" y="4" width="2" height="1" fill="${eyeColor}" />
    `;
  } else if (agent === "Codex") {
    pixels = `
      <rect x="1" y="1" width="1" height="1" fill="${p.accent}" />
      <rect x="7" y="1" width="1" height="1" fill="${p.accent}" />
      <rect x="1" y="2" width="7" height="4" fill="${p.body}" />
      <rect x="2" y="6" width="5" height="1" fill="${p.body}" />
      <rect x="1" y="7" width="2" height="1" fill="#3F3F46" />
      <rect x="6" y="7" width="2" height="1" fill="#3F3F46" />
      <rect x="2" y="3" width="1" height="2" fill="${eyeColor}" />
      <rect x="6" y="3" width="1" height="2" fill="${eyeColor}" />
      <rect x="4" y="5" width="1" height="1" fill="#3F3F46" />
    `;
  } else {
    pixels = `
      <rect x="3" y="1" width="3" height="1" fill="${p.accent}" />
      <rect x="2" y="2" width="5" height="1" fill="${p.body}" />
      <rect x="1" y="3" width="7" height="2" fill="${p.body}" />
      <rect x="2" y="5" width="5" height="2" fill="${p.body}" />
      <rect x="2" y="7" width="1" height="1" fill="${p.accent}" />
      <rect x="4" y="7" width="1" height="1" fill="#52525B" />
      <rect x="6" y="7" width="1" height="1" fill="${p.accent}" />
      <rect x="2" y="3" width="1" height="1" fill="${eyeColor}" />
      <rect x="4" y="3" width="1" height="1" fill="${mood === "reviewing" ? "#A78BFA" : "#27272A"}" />
      <rect x="6" y="3" width="1" height="1" fill="${eyeColor}" />
    `;
  }

  const cornerDot =
    mood === "working"
      ? `<span class="absolute -top-0.5 -right-0.5 h-2 w-2 bg-[#8B5CF6] animate-pulse"></span>`
      : mood === "blocked"
        ? `<span class="absolute -top-0.5 -right-0.5 h-2 w-2 bg-[#EF4444]"></span>`
        : mood === "done"
          ? `<span class="absolute -top-0.5 -right-0.5 h-2 w-2 bg-[#22C55E]"></span>`
          : "";

  return `
    <div class="relative flex items-center justify-center rounded-[5px] border border-[#27272A] bg-[#0A0A0B] shrink-0 ${animClass}" data-style="width:${size}px;height:${size}px" aria-hidden="true">
      <svg width="${size - 8}" height="${size - 8}" viewBox="0 0 9 8" shape-rendering="crispEdges">
        ${pixels}
      </svg>
      ${cornerDot}
    </div>
  `;
}

export function renderPixelProgressBar(value, segments = 10, tone = "purple", animated = false) {
  const filled = Math.round((Math.max(0, Math.min(100, value)) / 100) * segments);
  const colorMap = {
    purple: "bg-[#8B5CF6]",
    green: "bg-[#22C55E]/80",
    amber: "bg-[#F59E0B]/80",
    red: "bg-[#EF4444]/80",
    muted: "bg-[#52525B]",
  };
  const activeColor = colorMap[tone] || colorMap.purple;
  let cells = "";
  for (let i = 0; i < segments; i++) {
    const cls =
      i < filled
        ? activeColor
        : animated && i === filled && filled < segments
          ? "bg-[#A78BFA]/70 animate-pulse"
          : "bg-[#1F1F23]";
    cells += `<span class="h-[6px] flex-1 ${cls}"></span>`;
  }
  return `<div class="flex items-center gap-[3px]" role="progressbar" aria-valuenow="${value}" aria-valuemin="0" aria-valuemax="100">${cells}</div>`;
}

export function renderPixelLoader(label) {
  const order = [0, 1, 2, 5, 8, 7, 6, 3, 4];
  const cells = Array.from({ length: 9 })
    .map((_, idx) => {
      const delayIdx = order.indexOf(idx);
      const style = isReducedMotion()
        ? `opacity:${idx % 2 === 0 ? 0.9 : 0.3}`
        : `animation:pixelPulse 900ms steps(2, end) infinite;animation-delay:${delayIdx * 80}ms`;
      return `<span class="h-2.5 w-2.5 bg-[#8B5CF6]" data-style="${style}"></span>`;
    })
    .join("");

  return `
    <div class="flex flex-col items-center justify-center gap-3">
      <div class="grid grid-cols-3 gap-[3px]" aria-hidden="true">${cells}</div>
      <span class="font-mono text-xs text-[#A1A1AA]">${escapeHtml(label)}</span>
    </div>
  `;
}

export function renderStateBadge(state, compact = false) {
  const meta = STATE_META[state] || STATE_META.Waiting;
  const spinCls = state === "Starting" ? " animate-spin" : "";
  return `
    <span class="inline-flex items-center gap-1.5 rounded-[4px] border px-1.5 py-0.5 text-[11px] font-medium leading-none tracking-tight ${meta.bgClass} ${meta.borderClass} ${meta.textClass}">
      <i data-lucide="${meta.icon}" class="h-3 w-3 shrink-0${spinCls}"></i>
      <span>${escapeHtml(compact ? meta.shortLabel : meta.label)}</span>
    </span>
  `;
}

export function renderDissolveGrid(cols = 8, rows = 5) {
  if (isReducedMotion()) return "";
  let cells = "";
  for (let i = 0; i < cols * rows; i++) {
    const delay = ((i * 37) % 11) * 14;
    cells += `<div class="bg-[#0A0A0B]" data-style="animation:pixelDissolveOut 220ms cubic-bezier(0.22, 1, 0.36, 1) ${delay}ms forwards"></div>`;
  }
  return `<div class="pointer-events-none absolute inset-0 z-40 grid overflow-hidden" data-style="grid-template-columns:repeat(${cols},minmax(0,1fr));grid-template-rows:repeat(${rows},minmax(0,1fr))" aria-hidden="true">${cells}</div>`;
}

export function initPixelGrid() {
  const canvas = document.getElementById("pixel-grid");
  const ctx = canvas.getContext("2d");
  let width = 0,
    height = 0,
    rafId = 0;
  const pointer = { x: -999, y: -999, active: false };
  const cell = 24;

  function resize() {
    const parent = canvas.parentElement;
    if (!parent) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = parent.clientWidth;
    height = parent.clientHeight;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    canvas.style.width = width + "px";
    canvas.style.height = height + "px";
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw();
  }

  function draw() {
    ctx.clearRect(0, 0, width, height);
    const active = pointer.active && !isReducedMotion();
    const radius = 150;
    for (let x = 12; x < width; x += cell) {
      for (let y = 12; y < height; y += cell) {
        let alpha = 0.08;
        let isPurple = false;
        if (active) {
          const dist = Math.hypot(x - pointer.x, y - pointer.y);
          if (dist < radius) {
            const t = 1 - dist / radius;
            alpha = 0.08 + t * t * 0.32;
            isPurple = t > 0.35;
          }
        }
        ctx.fillStyle = isPurple
          ? `rgba(139, 92, 246, ${alpha.toFixed(3)})`
          : `rgba(161, 161, 170, ${alpha.toFixed(3)})`;
        ctx.fillRect(x, y, 2, 2);
      }
    }
  }

  window.addEventListener("resize", resize);
  window.addEventListener(
    "pointermove",
    (e) => {
      if (isReducedMotion()) return;
      const rect = canvas.getBoundingClientRect();
      pointer.x = e.clientX - rect.left;
      pointer.y = e.clientY - rect.top;
      pointer.active = true;
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(draw);
    },
    { passive: true },
  );

  window.addEventListener("pointerleave", () => {
    pointer.active = false;
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(draw);
  });

  resize();
}
