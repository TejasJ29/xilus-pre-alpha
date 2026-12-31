/* global document, requestAnimationFrame, console */
// Puts HTML on the page by changing only what is different. The elements stay the same ones, so a colour can
// fade, a sign can turn into the next one, and what the user points at or types in does not blink.
//
// data-key="..."   the same thing as before, also at another place
// data-enter       comes in softly, if it was not there the last time
// data-move        slides to its new place
// data-own         its inside belongs to other code and is left alone
import { createElement } from "lucide";
import * as icons from "./icons.js";
import { isReducedMotion } from "./design.js";
import { EASE_OUT } from "./motion.js";

const styles = new WeakMap(); // the text of data-style an element has now

function giveStyle(el, text) {
  if (styles.get(el) === text) return;
  // The rules of the page allow no style attribute, only this.
  el.style.cssText = text;
  styles.set(el, text);
}

export function applyStyles(root) {
  for (const el of root.querySelectorAll("[data-style]")) {
    giveStyle(el, el.dataset.style);
    el.removeAttribute("data-style");
  }
}

const pascal = (name) => name.replace(/(^|-)(\w)/g, (_, _dash, letter) => letter.toUpperCase());

export function applyIcons(root) {
  for (const el of root.querySelectorAll("i[data-lucide]")) {
    const name = el.dataset.lucide;
    const icon = icons[pascal(name)];
    if (icon === undefined) {
      console.warn(`The icon ${name} is missing in icons.js.`);
      continue;
    }
    const svg = createElement(icon);
    svg.setAttribute("class", el.className);
    svg.setAttribute("aria-hidden", "true");
    svg.dataset.icon = name;
    el.replaceWith(svg);
  }
}

const isElement = (node) => node.nodeType === 1;
const keyOf = (node) => (isElement(node) ? (node.dataset.key ?? (node.id || null)) : null);
const isAlike = (a, b) =>
  a.nodeType === b.nodeType && a.nodeName === b.nodeName && a.dataset?.icon === b.dataset?.icon;

function syncAttributes(el, next) {
  const isTyping = el === document.activeElement;
  for (const { name } of [...el.attributes]) {
    // A style can also come from a drag (windows.js), and "open" from the user.
    if (name === "style" || name === "open" || next.hasAttribute(name)) continue;
    el.removeAttribute(name);
  }
  for (const { name, value } of next.attributes) {
    if (name === "data-style" || name === "style") continue;
    if (name === "value" && el.value !== value && !isTyping) el.value = value;
    if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  }
  if (next.dataset.style !== undefined) giveStyle(el, next.dataset.style);
  else if (styles.has(el)) giveStyle(el, "");
}

function sync(node, next, added) {
  if (!isElement(node)) {
    if (node.nodeValue !== next.nodeValue) node.nodeValue = next.nodeValue;
    return;
  }
  if (node.nodeName === "CANVAS") {
    Object.assign(node.dataset, next.dataset); // its size is set by the code that paints it
    return;
  }
  syncAttributes(node, next);
  if (node.dataset.own === undefined && node.nodeName !== "TEXTAREA") syncChildren(node, next, added);
}

function syncChildren(parent, next, added) {
  const old = [...parent.childNodes];
  const byKey = new Map(old.map((node) => [keyOf(node), node]));
  const loose = old.filter((node) => keyOf(node) === null);
  const kept = new Set();
  let at = parent.firstChild;
  for (const wanted of [...next.childNodes]) {
    const key = keyOf(wanted);
    let found =
      key === null ? loose.find((node) => !kept.has(node) && isAlike(node, wanted)) : byKey.get(key);
    if (found !== undefined && !isAlike(found, wanted)) found = undefined;
    if (found === undefined) {
      parent.insertBefore(wanted, at);
      added.push(wanted);
      continue;
    }
    kept.add(found);
    if (found === at) at = at.nextSibling;
    else parent.insertBefore(found, at);
    sync(found, wanted, added);
  }
  for (const node of old) if (!kept.has(node)) node.remove();
}

const drawn = new WeakMap(); // the HTML a place was drawn from
const STAGGER_MS = 35;
const placesOf = (mount) =>
  new Map([...mount.querySelectorAll("[data-move]")].map((el) => [el, el.getBoundingClientRect().top]));

export function draw(mount, html) {
  if (drawn.get(mount) === html) return false;
  const isFirst = !drawn.has(mount) || mount.childNodes.length === 0;
  drawn.set(mount, html);
  const template = document.createElement("template");
  template.innerHTML = html;
  applyIcons(template.content);
  const isStill = isFirst || isReducedMotion() || document.hidden;
  const before = isStill ? null : placesOf(mount);
  const added = [];
  syncChildren(mount, template.content, added);
  applyStyles(mount);
  if (isStill) return true;
  const news = added
    .filter(isElement)
    .flatMap((el) => [...(el.matches("[data-enter]") ? [el] : []), ...el.querySelectorAll("[data-enter]")]);
  news.forEach((el, index) => {
    el.animate(
      [
        { opacity: 0, transform: "translateY(6px)" },
        { opacity: 1, transform: "none" },
      ],
      {
        duration: 240,
        delay: Math.min(index, 8) * STAGGER_MS,
        easing: EASE_OUT,
        fill: "backwards",
      },
    );
  });
  slide(before);
  return true;
}

// What has moved starts where it was.
function slide(before) {
  requestAnimationFrame(() => {
    for (const [el, top] of before) {
      const way = el.isConnected ? top - el.getBoundingClientRect().top : 0;
      if (Math.abs(way) < 2 || Math.abs(way) > 1200) continue;
      el.animate([{ transform: `translateY(${way}px)` }, { transform: "none" }], {
        duration: 280,
        easing: EASE_OUT,
      });
    }
  });
}
