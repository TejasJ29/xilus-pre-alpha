import { describe, expect, it } from "vitest";
import { removeHidden } from "./hidden-chars.ts";
import { cleanNote, plainText } from "./run/findings.ts";
import { hasControlChars } from "./storage/tasks.ts";

const code = (ch: string) => `U+${ch.codePointAt(0)!.toString(16).toUpperCase()}`;

describe("hidden characters", () => {
  it("are refused in tasks and removed from text", () => {
    const points = [
      0x00, 0x1b, 0x7f, 0x85, // controls
      0xad, 0x61c, 0x180e, 0x200b, 0x200d, 0x202e, 0x2062, 0x206a, 0xfeff, 0xfff9, // format
      0x2028, 0x2029, // separators
      0xfe00, 0xfe0f, 0xe0100, 0xe01ef, 0x180b, 0x180f, // variation selectors
      0x115f, 0x1160, 0x3164, 0xffa0, // Hangul fillers
      0x2800, 0x1d159, 0x34f, 0x17b4, // blanks and joiners
      0xe000, 0xf8ff, 0x10fffd, // private use
      0x378, 0xfdd0, 0xffff, 0xe0000, 0xe0fff, // unassigned and noncharacters
      0xe0041, 0xe007f, // tags
      0xd800, 0xdc00, // lone surrogates
    ]; // prettier-ignore
    for (const point of points) {
      const ch = String.fromCodePoint(point);
      expect(hasControlChars(`x${ch}y`, false), code(ch)).toBe(true);
      expect(hasControlChars(`x${ch}y`, true), code(ch)).toBe(true);
      // Not "y": ESC and a letter is a terminal command, which is removed as a whole.
      expect(plainText(`x${ch}\u00e9`, 100), code(ch)).toBe("x\u00e9");
    }
  });

  it("do not include what people write and see", () => {
    const texts = [
      'plain text, 100% #1 * 2 (a-b_c) "quoted" `code`',
      "caf\u00e9 cafe\u0301 \u4f60\u597d \ud55c\uae00 \u0939\u093f\u0928\u094d\u0926\u0940",
      "\u05e9\u05b8\u05c1 \u0627\u0644\u0639\u0631\u0628\u064a\u0629 \u06dd\u0661 \u0600\u0662",
      "no\u00a0break \u3000 wide \u2800".replace("\u2800", "\u2801"),
      "\u{1f600} \u{1f44d}\u{1f3fd} \u{1f1eb}\u{1f1f7}",
      "\u2764\ufe0f \u263a\ufe0e \u{1f5d1}\ufe0f \u00a9\ufe0f",
      "1\ufe0f\u20e3 #\ufe0f\u20e3 2\u20e3",
    ];
    for (const text of texts) {
      expect(hasControlChars(text, false), text).toBe(false);
      expect(plainText(text, 1000), text).toBe(text);
    }
  });

  it("allow one emoji style selector, only after an emoji", () => {
    const heart = "\u2764";
    const cases: [string, string][] = [
      [`${heart}\ufe0f\ufe0f`, `${heart}\ufe0f`],
      [`${heart}\ufe0e\ufe0f`, `${heart}\ufe0e`],
      [`${heart}\ufe01`, heart],
      [`${heart} \ufe0f`, `${heart} `],
      ["a\ufe0f", "a"],
      ["\u4f60\ufe0e", "\u4f60"],
      ["\ufe0fx", "x"],
      ["1\ufe0f", "1"],
      ["#\ufe0e", "#"],
    ];
    for (const [bad, left] of cases) {
      expect(hasControlChars(bad, false), JSON.stringify(bad)).toBe(true);
      expect(removeHidden(bad, ""), JSON.stringify(bad)).toBe(left);
    }
  });

  it("keep today's rule for joined emoji: the joiner is refused and removed", () => {
    const joined = "\u{1f469}\u200d\u{1f4bb}";
    expect(hasControlChars(joined, false)).toBe(true);
    expect(plainText(joined, 100)).toBe("\u{1f469}\u{1f4bb}");
  });

  it("cannot be used to get a secret past the filter", () => {
    expect(plainText("sk-ant-api03\ufe0f-abcdefghijkl", 100)).toBe("[REDACTED]");
  });

  it("drop a soft hyphen from a note instead of refusing it", () => {
    expect(cleanNote("hy\u00adphen")).toBe("hyphen");
    expect(cleanNote("\u00ad")).toBeNull();
  });

  it("leave line breaks and tabs to the caller", () => {
    expect(hasControlChars("a\r\n\tb", true)).toBe(false);
    for (const ch of ["\n", "\r", "\t"]) expect(hasControlChars(`a${ch}b`, false)).toBe(true);
  });
});
