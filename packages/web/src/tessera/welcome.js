/* global document, setTimeout, KeyboardEvent */
// What a new user sees first, and the short picture while the app opens. Three pages: what this is, how it works,
// and which AI does the work. It is shown once; Settings > About shows it again.
import { readSaved, readTab, writeSaved, writeTab } from "../studio/lib/saved.ts";
import { renderPixelMascot } from "./design.js";
import { draw } from "./draw.js";
import { logoHtml } from "./home.js";
import { tileSign } from "./tiles.js";

const SEEN = "tessera-welcome-seen";
const OPENED = "tessera-opened";
const OPENING_MS = 750;

const who = (figures, title, text) =>
  `<li><span class="welcome-who">${figures}</span><span><strong>${title}</strong>${text}</span></li>`;
const figure = (agent) => renderPixelMascot(agent, "idle", 36);

const PAGES = [
  {
    title: "Welcome to Tessera",
    body: `<p>Say what you want to build. A small team of AI agents plans it, builds it and checks it, here on your computer.</p>`,
    main: ["welcome-next", "See how it works"],
    other: "Skip",
  },
  {
    title: "From a wish to finished work",
    body: `<ol>
      ${who(figure("Lead"), "The Lead makes the plan", "It splits your wish into steps. Nothing starts before you say so.")}
      ${who(figure("Claude") + figure("Codex") + figure("OpenCode"), "The builders work side by side", "Each one has a step, and a copy of your project to work in.")}
      ${who(figure("Reviewer"), "Every step is checked", "By the checks of your project, and by a reviewer who did not build it.")}
      ${who(tileSign("needs", { size: 24 }), "You have the last word", "Nothing goes into your project without your OK.")}
    </ol>`,
    main: ["welcome-next", "Go on"],
    other: "Skip",
  },
  {
    title: "Bring the AI you already have",
    body: `<p>Tessera works with Claude Code, Codex and OpenCode, if they are on this computer. You sign in inside those tools, so never type a password or a key in here.</p>`,
    main: ["welcome-connect", "Connect your AI"],
    other: "Later",
  },
];

const pageHtml = (at) => {
  const { title, body, main, other } = PAGES[at];
  const [action, label] = main;
  const steps = PAGES.map(
    (page, index) =>
      `<button type="button" data-action="welcome-page" data-page="${index}" ${index === at ? 'aria-current="step"' : ""} aria-label="Page ${index + 1}: ${page.title}" class="welcome-dot"></button>`,
  );
  return `<div class="welcome" role="dialog" aria-modal="true" aria-label="${title}">
    <div class="welcome-page" data-key="page-${at}" data-enter>
      ${at === 0 ? logoHtml(112) : ""}
      <h1 tabindex="-1">${title}</h1>
      ${body}
    </div>
    <div class="welcome-foot" data-key="foot">
      <div class="welcome-dots" role="group" aria-label="Pages">${steps.join("")}</div>
      <span class="grow"></span>
      <button type="button" data-key="skip" data-action="welcome-close" class="btn btn-quiet">${other}</button>
      <button type="button" data-key="main" data-action="${action}" class="btn btn-main">${label}</button>
    </div>
  </div>`;
};

// `onClose`: it is over, by going through it or by skipping it. `onConnect`: go on with the AIs.
export function createWelcome({ onClose, onConnect }) {
  let at = null; // the page that is open
  const mount = () => document.getElementById("welcome-mount");

  function show(page) {
    const isTurned = at !== null;
    at = Math.min(Math.max(page, 0), PAGES.length - 1);
    document.getElementById("app-shell").inert = true;
    draw(mount(), pageHtml(at));
    // The keyboard goes on with the main button, and a screen reader hears the new page.
    if (isTurned) mount().querySelector("h1").focus({ preventScroll: true });
    else mount().querySelector(".btn-main").focus({ preventScroll: true });
  }

  function close(goOn) {
    writeSaved(SEEN, "yes");
    writeTab(OPENED, "yes");
    at = null;
    draw(mount(), "");
    document.getElementById("app-shell").inert = false;
    goOn();
  }

  return {
    isOpen: () => at !== null,
    isNew: () => readSaved(SEEN) === null,
    open: () => show(0),
    key(e) {
      if (!(e instanceof KeyboardEvent) || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === "Escape") close(onClose);
      else if (e.key === "ArrowRight") show(at + 1);
      else if (e.key === "ArrowLeft") show(at - 1);
      else return;
      e.preventDefault();
    },
    actions: {
      "welcome-next": () => show(at + 1),
      "welcome-page": (el) => show(Number(el.dataset.page)),
      "welcome-close": () => close(onClose),
      "welcome-connect": () => close(onConnect),
    },
  };
}

// The name of the app while it gets everything ready: once for each start, not when the page is only loaded again.
// Calling the result takes it away, and never before the last tile lies.
export function showOpening() {
  if (readTab(OPENED) !== null) return () => {};
  writeTab(OPENED, "yes");
  const el = document.createElement("div");
  el.className = "opening";
  el.setAttribute("aria-hidden", "true");
  el.innerHTML = logoHtml(72);
  document.body.append(el);
  const laid = new Promise((resolve) => setTimeout(resolve, OPENING_MS));
  return () =>
    void laid.then(() => {
      el.classList.add("is-over");
      setTimeout(() => el.remove(), 300);
    });
}
