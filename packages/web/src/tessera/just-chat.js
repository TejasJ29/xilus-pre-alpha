/* global document */
// The screen for "Just chat". It looks like the chat with the Lead and uses the same drawing (chat-view.js),
// but there is no team, no plan and no steps. The words are in just-chat.ts.
//
// `page` is what the screen lends it: the requests, and how to go to this screen and draw it.
import { withPending } from "./chat.ts";
import { fitInput, followScroll, ONLY_FILES, renderChatShell, updateChat, updateSend } from "./chat-view.js";
import { escapeHtml } from "./design.js";
import { createDrafts } from "./drafts.ts";
import { joinDrafts, notSentText, TALK_LIMITS, talkItems } from "./just-chat.ts";
import { shortTitle } from "./runs.ts";
import { TEMPLATE_LOOKS } from "./templates.js";

const NEW = "new"; // the draft of a chat that is not started yet
const SHELL = {
  label: "Chat with the AI",
  box: "Message to the AI",
  placeholder: "Ask anything...",
  send: "talk-send",
  stop: "talk-stop",
  hint: escapeHtml(TALK_LIMITS),
};
const SPEAKER = { name: "AI", figure: "Claude" };
const { starters } = TEMPLATE_LOOKS.find(({ id }) => id === "just-chat");

const introHtml = () => `
  <div class="mx-auto w-full max-w-[740px] px-5 pt-[14vh]">
    <h2 class="text-2xl font-medium tracking-tight text-bright">What do you want to talk about?</h2>
    <p class="mt-1.5 text-[15px] text-soft">Ask a question or think out loud. Want something built? <button type="button" data-action="nav-home" class="link mr-0">Start a chat with the Lead</button></p>
    <div class="home-ideas -mx-2.5">${starters
      .map(
        (text, index) =>
          `<button type="button" data-action="talk-starter" data-index="${index}" class="row"><i data-lucide="arrow-up-right"></i>${escapeHtml(text)}</button>`,
      )
      .join("")}</div>
  </div>`;

export function createJustChat(page) {
  const { api } = page; // and page.composer(): what is around the message box
  const drafts = createDrafts("talk"); // chat id or NEW: what is typed there and not sent
  let chats = [];
  let openId = null; // null: a new chat
  let chat = null; // the open one with all its turns, once it is loaded
  let problem = null;
  let isSending = false;
  let pending = null; // a message on its way: it shows at once

  const key = () => openId ?? NEW;
  const isLocked = () => isSending || (openId !== null && chat === null);
  // Not once the server has it, and not in another chat.
  const pendingHere = () =>
    pending?.at === key() && !isAnswering() ? { text: pending.text, files: pending.files } : null;
  const isAnswering = () => chat?.state === "answering";

  function draw(toEnd = false) {
    if (!page.isShown() || document.getElementById("talk") === null) return;
    const turns = chat?.turns.length ?? 0;
    const items = withPending(chat === null ? [] : talkItems(chat), turns, pendingHere());
    const isEmpty = openId === null && pendingHere() === null;
    document.getElementById("talk-intro").classList.toggle("hidden", !isEmpty);
    updateChat(items, {
      toEnd,
      isFirst: pending !== null,
      isAnswering: isAnswering(),
      isSending: isSending || (openId !== null && chat === null),
      problem,
      boardRunId: null,
      isBusy: () => isSending,
      speaker: SPEAKER,
    });
    page.paint();
  }

  function attach() {
    const id = key();
    const input = document.getElementById("chat-input");
    fitInput(input);
    followScroll();
    page.composer().attach();
    input.addEventListener("input", () => {
      drafts.set(id, input.value);
      fitInput(input);
      updateSend(isLocked());
    });
    input.addEventListener("keydown", (e) => {
      // While a word is being composed (for example in Hindi or Japanese), Enter only accepts the word.
      if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
      e.preventDefault();
      void send();
    });
  }

  // The frame is made once per chat and then only filled, so the message box and its cursor stay.
  function render() {
    const mount = document.getElementById("screen-mount");
    const isNew = document.getElementById("talk")?.dataset.chat !== key();
    if (isNew) {
      mount.innerHTML = `
        <section id="talk" data-chat="${escapeHtml(key())}" aria-label="Just chat" class="flex h-full flex-col bg-surface">
          <div id="talk-intro" class="chat-in hidden shrink-0">${introHtml()}</div>
          ${renderChatShell(drafts.get(key()) ?? "", SHELL)}
        </section>`;
      attach();
    }
    draw(isNew);
  }

  async function load() {
    const id = openId;
    const [list, open] = await Promise.all([
      api.get("/api/chats"),
      id === null ? null : api.get(`/api/chats/${id}`),
    ]);
    if (list.ok) chats = list.data;
    if (open === null || id !== openId) return; // another one was opened meanwhile
    if (open.ok) chat = open.data;
    else if (chat === null) problem = `This chat could not be loaded: ${open.error}`;
  }

  // One request at a time. `work` gives the reply; a problem is shown at the message box.
  async function request(work) {
    if (isSending || api === null) return null;
    const id = openId;
    isSending = true;
    problem = null;
    draw();
    let reply;
    try {
      reply = await work();
    } finally {
      isSending = false;
    }
    const isSame = openId === id;
    if (!reply.ok) pending = null;
    if (reply.ok && isSame && id === null) {
      // It has begun: what is typed and attached now belongs to it.
      openId = reply.data.chatId;
      if (pending !== null) pending.at = openId;
      page.composer().move(NEW, openId);
      const typed = drafts.get(NEW);
      if (typed !== undefined) drafts.set(openId, typed);
      drafts.delete(NEW);
    }
    if (!reply.ok) {
      if (isSame) problem = notSentText(reply);
      if (!isSame || !page.isShown()) page.toast(notSentText(reply));
    }
    await page.refresh();
    pending = null;
    if (page.isShown()) render();
    draw(reply.ok);
    return reply;
  }

  function post(text, files) {
    pending = { at: key(), text, files };
    const body = { text, files: files.map(({ id }) => id) };
    return request(() =>
      api.send("POST", openId === null ? "/api/chats" : `/api/chats/${openId}/messages`, body),
    );
  }

  function setDraft(at, text) {
    if (text === "") drafts.delete(at);
    else drafts.set(at, text);
    const input = document.getElementById("chat-input");
    if (input === null || !page.isShown() || key() !== at) return;
    input.value = text;
    fitInput(input);
    updateSend(isLocked());
  }

  // The box is empty at once. What could not be sent comes back, before anything written meanwhile.
  async function send() {
    const composer = page.composer();
    const at = key();
    const text = document.getElementById("chat-input").value.trim();
    const files = [...composer.files()];
    if (isLocked() || isAnswering()) return;
    if ((text === "" && files.length === 0) || composer.isUploading()) return;
    setDraft(at, "");
    composer.take(at, files);
    const reply = await post(text || ONLY_FILES, files);
    if (reply?.ok) return;
    setDraft(at, joinDrafts(text, drafts.get(at) ?? ""));
    composer.giveBack(at, files);
  }

  function show(id) {
    if (id !== openId) {
      openId = id;
      chat = null;
      problem = null;
    }
    page.show();
    document.getElementById("chat-input")?.focus();
    if (id !== null) void page.refresh();
  }

  // From the first page: what was typed there comes along, and is not sent by itself.
  function openNew(text = "") {
    drafts.set(NEW, joinDrafts(drafts.get(NEW) ?? "", text));
    document.getElementById("talk")?.remove(); // its box must show the draft
    show(null);
  }

  function useStarter(text) {
    // Another example takes the place of the first one; own words stay.
    if (starters.includes(drafts.get(NEW)?.trim())) drafts.delete(NEW);
    openNew(text);
  }

  const actions = [
    ["talk-new", () => openNew()],
    ["talk-open", (el) => show(el.dataset.id)],
    ["talk-send", () => void send()],
    ["talk-stop", () => void request(() => api.send("POST", `/api/chats/${openId}/stop`))],
    ["talk-starter", (el) => useStarter(starters.at(Number(el.dataset.index)))],
  ];

  return {
    actions,
    load,
    render,
    show,
    openNew,
    resend() {
      const { text, files = [] } = chat.turns.at(-1);
      void post(text, files);
    },
    key,
    list: () => chats,
    openId: () => openId,
    title: () => shortTitle(chats.find(({ id }) => id === openId)?.title ?? "New chat"),
    // Everything that is on screen, to draw again only when something changed.
    shown: () => [chats, chat, problem],
  };
}
