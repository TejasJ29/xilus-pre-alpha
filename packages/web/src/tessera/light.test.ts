import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
// @ts-expect-error: a plain JavaScript drawing file
import { mascotRects } from "./design.js";
// @ts-expect-error: a plain JavaScript drawing file
import { DAY, NIGHT } from "./office-draw.js";

const here = (path: string) => new URL(path, import.meta.url);
// Without the comments.
const read = (file: string) => readFileSync(here(file), "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
// The painted office has its colours in two lists of its own; below them it may write none either.
const withoutLists = (text: string) => text.replace(/^export const (?:NIGHT|DAY) = \{$[\s\S]*?^\};$/gm, "");
const namesOf = (text: string) =>
  new Map(
    [...text.matchAll(/^\s+(--[\w-]+):\s*([^;]+);/gm)].map(([, name = "", value = ""]) => [name, value]),
  );

const dark = namesOf(read("tessera.css"));
const light = namesOf(read("light.css"));
const isColour = (value: string) => /^(#|rgb|\d+ \d+ \d+$|0 \d+px)/.test(value);

type Colours = Map<string, string>;
const LOOKS: [string, Colours][] = [
  ["dark", dark],
  ["light", new Map([...dark, ...light])],
];

function valueIn(names: Colours, name: string): string {
  const value = names.get(name) ?? "";
  const other = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
  return other === undefined ? value : valueIn(names, other);
}

// How bright a colour is for the eye, and how far two of them are apart: the rule of the WCAG.
function brightness(hex: string): number {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5]
    .map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}
function contrast(one: string, other: string): number {
  const [a, b] = [brightness(one), brightness(other)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const LAYERS = ["ground", "surface", "raised", "lift"].map((name) => `--color-${name}`);
const tooWeak = (names: Colours, colours: string[], layers: string[], least: number) =>
  colours.flatMap((colour) =>
    layers
      .map((layer) => ({ colour, layer, is: contrast(valueIn(names, colour), valueIn(names, layer)) }))
      .filter(({ is }) => !(is >= least)),
  );

it("has a light value for every colour, and no name that nobody knows", () => {
  const colours = [...dark].filter(([, value]) => isColour(value)).map(([name]) => name);
  expect(colours.length).toBeGreaterThan(30); // it did find the names
  expect(colours.filter((name) => !light.has(name))).toEqual([]);
  expect([...light.keys()].filter((name) => !dark.has(name))).toEqual([]);
});

it.each(LOOKS)("can be read in the %s look", (_, names) => {
  const words = ["bright", "body", "soft", "faint", "iris-text", "iris-pale"];
  const signals = ["amber", "amber-pale", "rose", "rose-pale", "mint"];
  const texts = [...words, ...signals].map((name) => `--color-${name}`);
  expect(tooWeak(names, texts, LAYERS, 4.5)).toEqual([]);
  // The words on the main button, also when it is pointed at.
  expect(tooWeak(names, ["--color-on-iris"], ["--color-iris-fill", "--color-iris-lit"], 4.5)).toEqual([]);
});

it.each(LOOKS)("shows its controls and signs in the %s look", (look, names) => {
  const controls = ["--color-iris", "--color-iris-fill", "--tile-amber", "--tile-rose", "--tile-mint"];
  // An empty box to tick. In the dark look it is a little weaker, and stays as it is.
  if (look === "light") controls.push("--color-ghost");
  expect(tooWeak(names, controls, LAYERS, 3)).toEqual([]);
});

it("has clear layers: what is nearer is lighter, in both looks", () => {
  for (const [, names] of LOOKS) {
    const steps = LAYERS.map((layer) => brightness(valueIn(names, layer)));
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    for (const [at, layer] of LAYERS.slice(1).entries())
      expect(contrast(valueIn(names, layer), valueIn(names, LAYERS[at] ?? ""))).toBeGreaterThan(1.04);
  }
});

it("paints the office on the page of its look, and its words can be read on every floor", () => {
  expect(Object.keys(DAY).filter((name) => name !== "sun")).toEqual(Object.keys(NIGHT));
  for (const [room, names] of [
    [NIGHT, dark],
    [DAY, light],
  ] as const) {
    expect(room.page).toBe(names.get("--color-surface"));
    const texts = ["bright", "soft", "faint", "rose", "amber"].map((name) =>
      valueIn(names, `--color-${name}`),
    );
    for (const floor of room.floor)
      for (const text of texts) expect(contrast(text, floor), `${text} on ${floor}`).toBeGreaterThan(4.5);
    // The user's place, when a step has its desk beside it.
    for (const floor of room.you)
      for (const name of ["bright", "soft", "faint"])
        expect(contrast(valueIn(names, `--color-${name}`), floor), `${name} on ${floor}`).toBeGreaterThan(4);
    // The signs above the heads, wherever somebody stands.
    for (const sign of [room.amber, room.rose, room.mint, room.grey, room.talk])
      for (const behind of [...room.floor, ...room.lit, ...room.you, ...room.wall])
        expect(contrast(sign, behind), `${sign} on ${behind}`).toBeGreaterThan(3);
    // Where somebody works: the name, the agent, and what it does.
    for (const floor of room.lit)
      for (const name of ["bright", "soft", "iris-text"])
        expect(contrast(valueIn(names, `--color-${name}`), floor), `${name} on ${floor}`).toBeGreaterThan(
          4.5,
        );
  }
});

it("paints every figure in colours that have a name, also in a mood that does not show in its eyes", () => {
  for (const agent of ["Lead", "Claude", "Codex", "OpenCode", "Reviewer"])
    for (const mood of ["idle", "working", "reviewing", "blocked", "done", "still"]) {
      const used: string[] = mascotRects(agent, mood).map(({ color }: { color: string }) => color);
      expect(used.length, `${agent}, ${mood}`).toBeGreaterThan(8);
      expect(used.filter((name) => !dark.has(name))).toEqual([]);
    }
});

// A colour that is written where it is used is the same in both looks, and in one of them it is wrong.
// Two things may: a mask, where a colour only means "seen", and the picture of the user's own page.
it("writes no colour anywhere but beside its name", () => {
  const files = (folder: string) =>
    readdirSync(here(folder)).filter((file) => /\.(css|js|ts)$/.test(file) && !file.endsWith(".test.ts"));
  const own = ["tessera.css", "light.css"];
  const all = [...files("./"), ...files("./team/").map((file) => `team/${file}`)].filter(
    (file) => !own.includes(file),
  );
  expect(all.length).toBeGreaterThan(50); // it did find the files
  const written =
    /#(?:[\da-f]{8}|[\da-f]{6})\b|\b(?:rgb|hsl)a?\((?!var\()|okl(?:ch|ab)\(|-(?:white|black)\b|: (?:white|black)\b/i;
  const found = all.flatMap((file) =>
    withoutLists(read(file))
      .split("\n")
      .filter((line) => written.test(line) && !line.includes("preview-frame"))
      .map((line) => `${file}: ${line.trim()}`),
  );
  expect(found).toEqual([]);
});
