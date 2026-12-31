/* global document, setTimeout */
// The small texts above those who are at work: "Writes menu.html". They are real text beside the painted room, so
// they stay sharp and can be read aloud. Nobody walks while saying something, so they cost nothing for each picture.
import { isReducedMotion } from "./design.js";
import { tileSign } from "./tiles.js";

const CHANGE_MS = 220;
const OUT_MS = 160;

const isAtOnce = () => isReducedMotion() || document.hidden;
const spanOf = (className, textContent) =>
  Object.assign(document.createElement("span"), { className, textContent });

function lineOf(text) {
  const line = spanOf("", text);
  if (text.startsWith("Waits")) line.insertAdjacentHTML("afterbegin", tileSign("talk"));
  return line;
}

// The mouse can press it. For the keyboard there is a button at the desk, which opens the same card.
function chipOf(key, { text, name }) {
  const chip = Object.assign(document.createElement("li"), { className: "office-bubble" });
  Object.assign(chip.dataset, { action: "office-pick", office: key });
  const words = spanOf("office-words", "");
  words.append(lineOf(text));
  chip.append(spanOf("sr-only", `${name}: `), words);
  return chip;
}

// By a timer, because an animation does not end while its page is not shown.
function fadeOut(el, time) {
  el.setAttribute("aria-hidden", "true");
  if (isAtOnce()) return el.remove();
  el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: time, easing: "ease", fill: "forwards" });
  setTimeout(() => el.remove(), time);
}

// The bubble itself stays. Only its words change, and it becomes as wide as the new ones.
function change(chip, text) {
  const words = chip.querySelector(".office-words");
  const old = words.lastElementChild;
  const before = words.offsetWidth;
  old.classList.add("is-old");
  words.append(lineOf(text));
  fadeOut(old, CHANGE_MS / 2);
  if (isAtOnce()) return;
  const timing = { duration: CHANGE_MS, easing: "ease" };
  words.animate([{ width: `${before}px` }, { width: `${words.offsetWidth}px` }], timing);
  words.lastElementChild.animate([{ opacity: 0 }, { opacity: 0, offset: 0.3 }, { opacity: 1 }], timing);
}

export function createBubbles() {
  let chips = new Map(); // key: {text, chip}

  return {
    // `all`: key: {text, name, isCall, x, y}, the place above a head. `isCall`: it asks the user to press it.
    show(mount, all) {
      const next = new Map();
      for (const [key, one] of all) {
        const { text, isCall, x, y } = one;
        const old = chips.get(key);
        const isThere = old !== undefined && old.chip.isConnected;
        const chip = isThere ? old.chip : chipOf(key, one);
        chip.style.translate = `${Math.round(x)}px ${Math.round(y)}px`;
        chip.classList.toggle("is-call", isCall);
        next.set(key, { text, chip });
        if (isThere) {
          if (old.text !== text) change(chip, text);
          continue;
        }
        mount.append(chip);
        if (!isAtOnce()) chip.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: "ease" });
      }
      for (const [key, { chip }] of chips) if (!next.has(key)) fadeOut(chip, OUT_MS);
      chips = next;
    },
  };
}
