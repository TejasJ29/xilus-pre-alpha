import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { choiceFrom, isLightWith, LOOKS } from "./look.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const valueOf = (css: string, name: string) => new RegExp(`${name}: ([^;]+);`).exec(css)?.[1];

it("is dark for everybody who did not choose something else", () => {
  expect(choiceFrom(null)).toBe("dark");
  expect(choiceFrom("")).toBe("dark");
  expect(choiceFrom("something old")).toBe("dark");
  expect(LOOKS.map(({ choice }) => choiceFrom(choice))).toEqual(["dark", "light", "computer"]);
});

it("asks the computer only when the user wants that", () => {
  expect(isLightWith("dark", true)).toBe(false);
  expect(isLightWith("light", false)).toBe(true);
  expect(isLightWith("computer", true)).toBe(true);
  expect(isLightWith("computer", false)).toBe(false);
});

// public/look.js runs before anything is drawn. If it decided otherwise than the page, the look would jump.
function lookAtStart(read_: () => string | null, isComputerLight: boolean) {
  const dataset: { look?: string } = {};
  const bar = { content: "as written in the page" };
  runInNewContext(read("../../public/look.js"), {
    localStorage: { getItem: (name: string) => (name === "tessera-look" ? read_() : null) },
    matchMedia: () => ({ matches: isComputerLight }),
    document: { documentElement: { dataset }, querySelector: () => bar },
  });
  return { look: dataset.look, bar: bar.content };
}

it("starts with the look the page will have", () => {
  for (const saved of [null, "", "dark", "light", "computer", "something old"]) {
    for (const isComputerLight of [true, false]) {
      const isLight = isLightWith(choiceFrom(saved), isComputerLight);
      expect(lookAtStart(() => saved, isComputerLight).look, `${saved} ${isComputerLight}`).toBe(
        isLight ? "light" : undefined,
      );
    }
  }
});

it("stays dark where the browser keeps nothing", () => {
  const blocked = () => {
    throw new Error("blocked");
  };
  expect(lookAtStart(blocked, true)).toEqual({ look: undefined, bar: "as written in the page" });
});

it("colours the bar of the browser like the edge of the page", () => {
  expect(lookAtStart(() => "light", false).bar).toBe(valueOf(read("light.css"), "--color-ground"));
  const page = read("../../index.html");
  expect(/name="theme-color" content="([^"]+)"/.exec(page)?.[1]).toBe(
    valueOf(read("tessera.css"), "--color-ground"),
  );
});

it("is put on before the page is drawn", () => {
  const head = read("../../index.html").split("</head>")[0];
  expect(head).toContain('<script src="/look.js"></script>'); // no "defer", no "module": the page waits for it
});
