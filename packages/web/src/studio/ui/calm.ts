// Calm: no motion. It is on when the system asks for it, or when the user chose it in the settings.
import { useSyncExternalStore } from "react";
import { readSaved, writeSaved } from "../lib/saved.ts";

const KEY = "studio-calm";
const query = window.matchMedia("(prefers-reduced-motion: reduce)");
const listeners = new Set<() => void>();
let isChosen = readSaved(KEY) === "1";

const isCalm = () => isChosen || query.matches;
const mark = () => document.documentElement.classList.toggle("calm", isCalm());
const tell = () => {
  mark();
  for (const listener of listeners) listener();
};
query.addEventListener("change", tell);
mark();

export function setCalm(value: boolean): void {
  isChosen = value;
  writeSaved(KEY, value ? "1" : "0");
  tell();
}
export const isCalmChosen = () => isChosen;
export const isCalmFromSystem = () => query.matches;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
export const useCalm = () => useSyncExternalStore(subscribe, isCalm);
