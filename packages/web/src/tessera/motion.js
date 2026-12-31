/* global setTimeout, clearTimeout */
// The few movements that CSS alone cannot do. How long things take and why is in DESIGN.md.
import { isReducedMotion } from "./design.js";

export const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";

// Opens and closes with its height. `el` is drawn already as it should be in the end.
export function growFrom(el, height) {
  const end = el.offsetHeight;
  if (isReducedMotion() || Math.abs(end - height) < 2) return;
  el.animate([{ height: `${height}px` }, { height: `${end}px` }], { duration: 240, easing: EASE_OUT });
}

// Something was finished: its tile jumps for joy. The one place where the page is glad.
export function pop(el, delay = 0) {
  if (el === undefined || isReducedMotion()) return;
  el.animate([{ scale: 1 }, { scale: 1.45, offset: 0.35 }, { scale: 0.92, offset: 0.7 }, { scale: 1 }], {
    duration: 460,
    delay,
    easing: "ease-out",
  });
}

const flashes = new WeakMap();
// A short light on something the user was brought to.
export function flash(el) {
  clearTimeout(flashes.get(el));
  el.classList.remove("is-found");
  void el.offsetWidth; // begins anew
  el.classList.add("is-found");
  flashes.set(
    el,
    setTimeout(() => el.classList.remove("is-found"), 1200),
  );
}

export function scrollTo(el) {
  el?.scrollIntoView({ block: "nearest", behavior: isReducedMotion() ? "auto" : "smooth" });
}
