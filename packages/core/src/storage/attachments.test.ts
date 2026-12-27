/* eslint-disable security/detect-non-literal-fs-filename -- temp paths made by this test */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createChatFixture, initLine, resultLine, settled, textLine } from "../chat/test-helpers.ts";
import { createLeadChatFixture } from "../chat/lead-chat-test-helpers.ts";
import { git } from "../gate/test-helpers.ts";
import { createAttachments, filesIn, MAX_IMAGE_BYTES, type AttachedFile } from "./attachments.ts";

const PNG = Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.from([0, 1, 2])]);

let f: ReturnType<typeof createChatFixture>;
let store: ReturnType<typeof createAttachments>;
beforeEach(() => {
  f = createChatFixture();
  store = createAttachments(join(f.dir, "attachments"));
});
afterEach(() => {
  f.db.close();
  f.cleanUp();
});
function saved(name: string, content: Buffer | string): AttachedFile {
  const result = store.save(name, Buffer.from(content));
  if (!result.ok) throw new Error(result.reason);
  return result.file;
}

describe("files for a chat", () => {
  it("goes by what is in a file, not by its name", () => {
    expect(saved("notes.png", "only words")).toMatchObject({ kind: "text", name: "notes.png", size: 10 });
    expect(saved("a.txt", PNG)).toMatchObject({ kind: "image" });
    expect(store.read(saved("b", PNG).id)).toEqual(PNG);
  });

  it.each([
    ["an empty file", Buffer.alloc(0), /empty/],
    ["a program", Buffer.from([0x4d, 0x5a, 0, 1]), /only pictures/],
    ["bytes that are no text", Buffer.from([0xff, 0xfe, 0x41]), /only pictures/],
    ["a long text", Buffer.alloc(201 * 1024, "a"), /200 KB/],
    ["a huge picture", Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES)]), /5 MB/],
    ["a key", Buffer.from(`token ${"ghp_" + "a1B2".repeat(9)}`), /key or password/],
  ])("refuses %s", (_name, content, why) => {
    expect(store.save("file", content)).toMatchObject({ ok: false, reason: expect.stringMatching(why) });
    expect(existsSync(join(f.dir, "attachments"))).toBe(false);
  });

  it("keeps no path and no odd characters in a name", () => {
    expect(saved("../../etc/pass\nwd\u202e.txt", "x").name).toBe("pass_wd_.txt");
    expect(saved("C:\\me\\été 1.txt", "x").name).toBe("été 1.txt");
    expect(saved("..", "x").name).toBe("..");
  });

  it("finds only its own ids, and all or none", () => {
    const { id } = saved("a", "x");
    expect(store.find([id])).toHaveLength(1);
    expect(store.find([id, "00000000-0000-4000-8000-000000000000"])).toBeNull();
    for (const bad of ["../app.db", "", `../attachments/${id}`]) expect(store.read(bad)).toBeNull();
  });

  it("hands over copies under names of the app, in a new folder", () => {
    const [picture, words] = store.handOver([saved(".env", PNG), saved("opencode.json", "{}")], f.dir);
    expect(picture!.path).toMatch(/^attached-[0-9a-f]{8}\/file-1\.png$/);
    expect(words).toMatchObject({ name: "opencode.json", path: expect.stringMatching(/file-2\.txt$/) });
    expect(readFileSync(join(f.dir, words!.path), "utf8")).toBe("{}");
  });

  it("reads the log without trusting it", () => {
    expect(filesIn(undefined)).toEqual([]);
    expect(filesIn([null, 5, { id: "a" }, { id: "a", name: "b", size: 1, kind: "other" }])).toEqual([
      { id: "a", name: "b", size: 1, kind: "text" },
    ]);
  });
});

describe("attached to the plain chat", () => {
  const start = async (files: AttachedFile[], tools: string[]) => {
    f.fake({ lines: [initLine({ tools }), textLine("I see"), resultLine("I see")] });
    const chat = createChatFixture({ attachments: store });
    chat.fake({ lines: [initLine({ tools }), textLine("I see"), resultLine("I see")] });
    const started = chat.runner.start("look", files);
    if (!started.ok) throw new Error("refused");
    const done = await settled(chat.runner, started.chatId);
    await chat.runner.stopRunning();
    const args = JSON.parse(readFileSync(chat.files.args, "utf8")) as string[];
    const { prompt } = chat.runs()[0]!;
    const left = readdirSync(chat.chatsDir);
    chat.db.close();
    chat.cleanUp();
    return { done, prompt, left, tools: args[args.indexOf("--tools") + 1] };
  };

  it("gives the AI Read and nothing else, and leaves no copies", async () => {
    const file = saved("cat.png", PNG);
    const { done, prompt, tools, left } = await start([file], ["Read"]);
    expect(done).toMatchObject({ state: "ready", turns: [{ answer: "I see", files: [file] }] });
    expect(tools).toBe("Read");
    expect(prompt).toMatch(/FILES_START\n\{"name":"cat\.png","kind":"image","path":"attached-/);
    expect(left).toEqual([]);
  });

  it("throws the answer away if the run had more than that", async () => {
    expect((await start([saved("a", "x")], ["Read", "Bash"])).done.state).toBe("failed");
    expect((await start([], ["Read"])).done.state).toBe("failed");
  });
});

describe("attached to the chat with the Lead", () => {
  it("lies beside the copy of the project, also for the next answers, and never in the project", async () => {
    const lead = createLeadChatFixture();
    const runner = lead.makeRunner({ attachments: store });
    const idle = async () => {
      while (runner.running().length > 0) await new Promise((r) => setTimeout(r, 10));
    };
    const started = runner.start("look", "web-dev", null, { files: [saved("plan.txt", "blue")] });
    if (!started.ok) throw new Error("refused");
    await idle();
    runner.send(started.chatId, "and now?");
    await idle();
    const prompts = lead.runs().map(({ prompt }) => prompt);
    expect(prompts).toHaveLength(2);
    for (const prompt of prompts)
      expect(prompt).toContain('{"name":"plan.txt","kind":"text","path":"attached-');
    expect(git(lead.repo, "status", "--porcelain").trim()).toBe("");
    expect(readdirSync(lead.scratchDir)).toEqual([]);
    await runner.stopRunning();
    lead.db.close();
    lead.cleanUp();
  });
});
