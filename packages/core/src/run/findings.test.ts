import { describe, expect, it } from "vitest";
import { cleanNote, KEY_IN_NOTE, plainText, readNote, shortReason } from "./findings.ts";

describe("plainText", () => {
  it("keeps lines and tabs, and drops colours and characters nobody can see", () => {
    expect(plainText("a\r\n\tb\rc", 100)).toBe("a\n\tb\nc");
    const hidden = ["\u001b[31m", "\u0000", "\u200b", "\u202e", "\u2028", "\ufe0f", "\u{e0041}", "\u{e0100}"];
    for (const text of hidden) expect(plainText(`x${text}y`, 100)).toBe("xy");
    expect(plainText("caf\u00e9 \u4f60\u597d", 100)).toBe("caf\u00e9 \u4f60\u597d");
  });

  it("hides a secret that was split by an invisible character", () => {
    expect(plainText("sk-ant-\u200bapi03-abcdefghijkl", 100)).toBe("[REDACTED]");
  });

  it("cuts long text, at the end or at the start", () => {
    const long = `first ${"x".repeat(5000)} last`;
    expect(plainText(long, 50)).toMatch(/^first x+… \[truncated \d+ chars\]$/);
    const end = plainText(long, 50, "end");
    expect(end).toHaveLength(50);
    expect(end).toMatch(/^x+ last$/);
  });
});

describe("cleanNote", () => {
  it("keeps a wish about passwords word for word", () => {
    const note = "Password: at least 8 characters.\nToken: shown once";
    expect(cleanNote(note)).toBe(note);
  });

  it("hides what looks like a real key or password", () => {
    const key = "ghp_" + "a1B2".repeat(9);
    expect(cleanNote(`use ${key}`)).toBe("use [REDACTED]");
    expect(cleanNote("password: " + "hunter" + "2x")).toBe("password: [REDACTED]");
  });
});

describe("readNote", () => {
  const refused = (text: string, mayBeEmpty = false) => {
    const read = readNote(text, { mayBeEmpty });
    return read.ok ? null : read.reason;
  };

  it("refuses a real key or password, also one that a hidden character splits", () => {
    const key = "ghp_" + "a1B2".repeat(9);
    expect(refused(`use ${key}`)).toBe(KEY_IN_NOTE);
    expect(refused(`use ${key.slice(0, 9)}\u00ad${key.slice(9)}`, true)).toBe(KEY_IN_NOTE);
    expect(refused("password=" + "swordfish")).toBe(KEY_IN_NOTE);
  });

  it("gives an ordinary note back word for word", () => {
    const note = "Password: at least 8 characters.\nToken: shown once";
    expect(readNote(` ${note}\n`, { mayBeEmpty: false })).toEqual({ ok: true, note });
  });

  it("takes an empty note only where nothing has to be said", () => {
    expect(readNote("  ", { mayBeEmpty: true })).toEqual({ ok: true, note: "" });
    expect(refused("  ")).toMatch(/1 to 2000 characters/);
    expect(refused("x".repeat(2001), true)).toMatch(/at most 2000 characters/);
  });
});

it("shortReason keeps one short line of plain characters", () => {
  expect(shortReason(new Error("bad\n\u202ename"))).toBe("bad name");
  expect(shortReason("x".repeat(1000)).length).toBeLessThan(340);
});
