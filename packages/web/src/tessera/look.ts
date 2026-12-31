// The look of the page: dark, light, or like the computer. Every colour is a name (tessera.css), and the light look
// gives the same names other values (light.css) as soon as <html> says data-look="light". So nothing has to be drawn
// anew, except the office: that is a painted picture.
import { readSaved, writeSaved } from "../studio/lib/saved.ts";

const SAVED = "tessera-look"; // also in public/look.js, which puts the look on before anything is drawn
const COMPUTER_LIGHT = "(prefers-color-scheme: light)";

export type LookChoice = "dark" | "light" | "computer";
type Look = { choice: LookChoice; label: string; icon: string; command: string; also: string };
// `command`: what the search window calls it. `also`: what other programs call it, so that this is found too.
export const LOOKS: Look[] = [
  { choice: "dark", label: "Dark", icon: "moon", command: "Dark look", also: "dark mode, dark theme" },
  { choice: "light", label: "Light", icon: "sun", command: "Light look", also: "light mode, light theme" },
  {
    choice: "computer",
    label: "Like my computer",
    icon: "monitor",
    command: "Look like my computer",
    also: "system mode, system theme",
  },
];

// Dark is how Tessera looks. Only who asks for something else gets it.
export const choiceFrom = (saved: string | null): LookChoice =>
  LOOKS.find(({ choice }) => choice === saved)?.choice ?? "dark";
export const isLightWith = (choice: LookChoice, isComputerLight: boolean): boolean =>
  choice === "light" || (choice === "computer" && isComputerLight);

export const chosenLook = (): LookChoice => choiceFrom(readSaved(SAVED));
export const isLight = (): boolean => document.documentElement.dataset.look === "light";

function putOn(): void {
  const root = document.documentElement;
  const wanted = isLightWith(chosenLook(), window.matchMedia(COMPUTER_LIGHT).matches);
  if (wanted === isLight()) return;
  root.dataset.turning = "yes"; // nothing fades by itself now (tessera.css), so all of the page turns at once
  if (wanted) root.dataset.look = "light";
  else delete root.dataset.look;
  // The bar of the browser on a phone has the colour of the page's edge.
  const ground = getComputedStyle(root).getPropertyValue("--color-ground");
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", ground);
  void document.body.offsetHeight; // the browser takes over the new colours here, still without fading
  delete root.dataset.turning;
}

export function chooseLook(choice: LookChoice): void {
  writeSaved(SAVED, choice);
  putOn();
}

// The computer can change by itself in the evening, and the user can choose in another tab.
export function followLook(onChange: () => void): void {
  const look = () => {
    putOn();
    onChange();
  };
  window.matchMedia(COMPUTER_LIGHT).addEventListener("change", look);
  window.addEventListener("storage", ({ key }) => {
    if (key === SAVED || key === null) look(); // null: everything was cleared
  });
}
