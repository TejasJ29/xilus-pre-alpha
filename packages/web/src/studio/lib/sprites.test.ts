import { describe, expect, test } from "vitest";
import { COLS, ROWS, SPRITE_NAMES, spriteFor, spriteOf, tileAt, tilesOf } from "./sprites.ts";

describe("figures", () => {
  test.each(SPRITE_NAMES)("%s has 13 rows of 12 known tiles", (name) => {
    expect(spriteOf(name)).toHaveLength(ROWS);
    for (const row of spriteOf(name)) {
      expect(row).toHaveLength(COLS);
      expect(row).toMatch(/^[.bsvld]+$/);
    }
  });

  test("an agent gets the figure of its role, and added agents take turns", () => {
    expect(spriteFor("frontend")).toBe("frontend");
    expect(spriteFor("added-1")).toBe("horns");
    expect(spriteFor("added-4")).toBe("horns");
    expect(spriteFor("something new")).toBe("builder");
    expect(spriteFor(null)).toBe("builder");
    expect(spriteFor("constructor")).toBe("builder");
  });

  test("the tiles begin unseen and end exactly in their place", () => {
    for (const tile of tilesOf("claude")) {
      expect(tileAt(tile, 0).alpha).toBe(0);
      expect(tileAt(tile, 1)).toEqual({ x: tile.x, y: tile.y, alpha: 1 });
    }
  });
});
