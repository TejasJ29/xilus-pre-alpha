import { afterEach, expect, test, vi } from "vitest";
import { addressWithToken, goToOtherPage, openOtherPage, STUDIO, TESSERA } from "./other-page.ts";

const token = "A".repeat(43);
afterEach(() => vi.unstubAllGlobals());

test("in the same tab a plain link is enough, so the token is not in it", () => {
  expect(addressWithToken(STUDIO, { token, isStored: true }, false)).toBeNull();
  expect(addressWithToken(STUDIO, { token: null, isStored: false }, true)).toBeNull();
});

test("where the storage does not reach, the token goes after the #, never in the query", () => {
  for (const path of [STUDIO, TESSERA]) {
    const newTab = new URL(addressWithToken(path, { token, isStored: true }, true)!, "http://127.0.0.1:4317");
    expect([newTab.pathname, newTab.search, newTab.hash]).toEqual([path, "", `#token=${token}`]);
    expect(addressWithToken(path, { token, isStored: false }, false)).toBe(`${path}#token=${token}`);
  }
});

function press(change: Partial<MouseEvent>) {
  const [open, assign, preventDefault] = [vi.fn(), vi.fn(), vi.fn()];
  vi.stubGlobal("sessionStorage", { getItem: () => token });
  vi.stubGlobal("window", { open });
  vi.stubGlobal("location", { assign });
  const click = { button: 0, ctrlKey: false, metaKey: false, shiftKey: false, preventDefault, ...change };
  openOtherPage(click, STUDIO);
  return { open, assign, preventDefault };
}

test("a normal click is left to the browser, one for a new tab takes the token along", () => {
  expect(press({}).preventDefault).not.toHaveBeenCalled();
  expect(press({ button: 2 }).preventDefault).not.toHaveBeenCalled();
  for (const change of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) {
    const { open, assign, preventDefault } = press(change);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledWith(`/studio.html#token=${token}`, "_blank", "noopener");
    expect(assign).not.toHaveBeenCalled();
  }
});

test("without a link to follow, it goes there by itself", () => {
  const { assign } = press({ button: 2 });
  goToOtherPage(STUDIO);
  expect(assign).toHaveBeenCalledOnce();
  expect(assign.mock.calls[0]?.[0]).toMatch(/^\/studio\.html(?:#token=|$)/);
});
