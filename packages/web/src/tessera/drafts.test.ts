import { describe, expect, it } from "vitest";
import { createDrafts } from "./drafts.ts";

describe("unsent text", () => {
  it("is still there for a page that was loaded again", () => {
    createDrafts("chat").set("a", "half a sentence");
    // A new one, as after a reload: it reads what the tab has kept.
    expect(createDrafts("chat").get("a")).toBe("half a sentence");
  });

  it("is kept apart for each box, and gone once sent", () => {
    const chat = createDrafts("chat");
    const talk = createDrafts("talk");
    chat.set("x", "to the Lead");
    talk.set("x", "to the AI");
    expect([chat.get("x"), talk.get("x")]).toEqual(["to the Lead", "to the AI"]);
    chat.delete("x");
    talk.set("x", "");
    expect([chat.get("x"), talk.get("x")]).toEqual([undefined, undefined]);
  });

  it("does not grow for ever", () => {
    const drafts = createDrafts("many");
    for (let i = 0; i < 40; i++) drafts.set(String(i), "text");
    expect(drafts.get("0")).toBeUndefined();
    expect(drafts.get("39")).toBe("text");
  });
});
