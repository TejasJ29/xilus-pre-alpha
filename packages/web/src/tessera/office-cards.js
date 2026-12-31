/* global document, setTimeout */
// The card beside the room, for whoever was pressed: a step, the Lead, the checks or the reviewer. The Lead can be
// asked something there. The question goes into the chat of its plan, so there is only one talk with the Lead, and
// the card shows how the answer begins.
import { fitInput } from "./chat-view.js";
import { isPlanMode } from "./chat.ts";
import { escapeHtml, renderPixelMascot } from "./design.js";
import { waitsLine } from "./office-activity.ts";
import { answeredIn, hasAnswer, leadWork, lyingAt, planLines } from "./office-lead.ts";
import { notAskedText } from "./page-logic.ts";
import { headingOf } from "./runs.ts";
import { actionsHtml, bodyHtml, needsUser, stateWord, viewOf } from "./step-parts.js";
import { signOf, tileSign } from "./tiles.js";

const BOX = "office-question";
const MOST_LINES = 4;
const AGAIN_MS = 3000;

const cardHtml = ({ key, name, sign, state = "", look, body }) =>
  `<aside data-key="side-${escapeHtml(key)}" data-enter tabindex="-1" aria-label="${escapeHtml(name)}" class="canvas-side ${look}">
    <header>
      ${sign}
      <h2><span>${escapeHtml(name)}</span></h2>
      ${state}
      <button type="button" data-action="office-close" title="Close" aria-label="Close" class="icon-btn"><i data-lucide="x"></i></button>
    </header>
    <div class="step-body">${body}</div>
  </aside>`;

function stepCard(worker, { busy, look }) {
  const { run, key } = worker;
  const card = { ...worker.card, statusLine: waitsLine(run, worker.card) ?? worker.card.statusLine };
  const sign = signOf(card.state);
  // The talks are shown where the plan is open.
  const view = viewOf(run, { selectedId: card.id, busy, talks: [], canChange: false });
  return cardHtml({
    ...{ key, name: headingOf(card.title).title, sign: tileSign(sign, { size: 19 }) },
    ...{
      look: `${look} step-${sign}`,
      state: `<span class="step-state">${escapeHtml(stateWord(card))}</span>`,
    },
    body: `${bodyHtml(card, { ...view, isSelected: true })}
      <button type="button" data-action="office-open" data-office="${escapeHtml(key)}" class="btn btn-sm btn-quiet office-open">Open the plan<i data-lucide="chevron-right" class="h-3.5 w-3.5"></i></button>`,
  });
}

// One line for a step or a plan. `button`: what it does when it is pressed, or null.
function lineHtml({ key, title, about, state }, button) {
  const inside = `${tileSign(signOf(state))}<span class="min-w-0 flex-1 truncate">${escapeHtml(title)}</span><span class="office-about">${escapeHtml(about)}</span>`;
  const name = `data-key="line-${escapeHtml(key)}"`;
  return button === null
    ? `<p ${name} class="row office-line">${inside}</p>`
    : `<button type="button" ${name} ${button} class="row office-line">${inside}</button>`;
}

const faceHtml = (agent) => `<span class="office-face">${renderPixelMascot(agent, "idle", 24)}</span>`;

const STATIONS = {
  check: {
    name: "The checks",
    text: "Every step that was built comes here first, and your project's own checks run on it.",
    none: "Nothing is checked right now.",
    sign: () => tileSign("checking", { size: 19 }),
  },
  review: {
    name: "The reviewer",
    text: "A step that passed the checks is read here, by an AI that did not build it.",
    none: "Nothing to read right now.",
    sign: () => faceHtml("Reviewer"),
  },
};

function stationCard(place, { plans, look }) {
  const { name, text, none, sign } = STATIONS[place];
  const lying = lyingAt(place, plans);
  const lines = lying.map((one, index) =>
    lineHtml(
      { ...one, key: one.key ?? `whole-${index}` },
      one.key === null ? null : `data-action="office-pick" data-office="${escapeHtml(one.key)}"`,
    ),
  );
  const now = lines.length === 0 ? `<p class="office-quiet">${none}</p>` : lines.join("");
  return cardHtml({
    ...{ key: place, name, look, sign: sign() },
    body: `<p class="step-says">${text}</p><h3 class="part-title">Here now</h3>${now}`,
  });
}

// ---------------------------------------------------------------------------------------------
// The Lead
// ---------------------------------------------------------------------------------------------
function workHtml(work, isWaiting) {
  if (work.length === 0)
    return `<p class="step-says">${isWaiting ? "Waits for you." : "Has nothing to do right now."}</p>`;
  const more = work.length - MOST_LINES;
  const lines = work.slice(0, MOST_LINES).map(({ text }) => escapeHtml(text));
  return [...lines, ...(more > 0 ? [`And ${more} more.`] : [])]
    .map((line) => `<p class="step-says">${line}</p>`)
    .join("");
}

// What the user has to do about a whole plan stands right under it.
function callHtml(heads, runId, busy) {
  const head = heads.find(({ run, card }) => run.id === runId && needsUser(card));
  if (head === undefined) return "";
  const { card } = head;
  return `<div class="office-call step-${signOf(card.state)}"><p class="step-says">${escapeHtml(card.statusLine)}</p>${actionsHtml(card, { runId, busy, isSelected: true, canChange: false })}</div>`;
}

const THINKS = `<p class="office-answer"><span class="chat-thinking">The Lead is thinking…</span></p>`;

function talkHtml({ text, answered }) {
  const answer =
    answered === null
      ? THINKS
      : `<p class="${answered.isProblem ? "field-problem" : "office-answer"}">${escapeHtml(answered.text)}</p>${answered.more === null ? "" : `<p class="office-answer is-more">${escapeHtml(answered.more)}</p>`}`;
  return `<p class="office-asked"><span class="sr-only">You: </span>${escapeHtml(text)}</p>${answer}`;
}

// `planModeOf`: whether the user has pressed plan mode in this chat. `isUnseen`: whether a chat has news that nobody
// has looked at. `redraw`: draws the office again.
export function createOfficeCards({ api, planModeOf, isUnseen, refresh, redraw }) {
  const drafts = new Map(); // chat id: what is typed. It stays when the card is closed.
  const talks = new Map(); // chat id: {text, turn, answered, isSeen}, the last question from here
  let picked = null; // {chatId, title}: of several plans the one that is asked about
  let isSending = false;
  let problem = null; // {chatId, text}: why the question was not sent
  let shownChat = null; // the chat that the box belongs to now

  const url = (chatId) => `/api/lead-chats/${chatId}`;

  // The list of the chats says when an answer has come; only then its chat is asked for.
  async function load(chatId, talk) {
    talk.isLoading = true;
    const reply = await api.get(url(chatId));
    talk.isLoading = false;
    if (!reply.ok) return void setTimeout(redraw, AGAIN_MS);
    talk.answered = answeredIn(reply.data, { chatId, ...talk });
    redraw();
  }

  function follow(chats) {
    for (const [chatId, talk] of talks) {
      const chat = chats.find(({ id }) => id === chatId);
      // It went on in the chat itself, so here it would be old.
      const isOver = talk.answered !== null && (chat?.turns ?? 0) > talk.turn + 1;
      if (chat === undefined || isOver) talks.delete(chatId);
      else if (talk.answered === null && !talk.isLoading && hasAnswer({ chatId, ...talk }, chats))
        void load(chatId, talk);
      else if (talk.answered !== null && !isUnseen(chatId)) talk.isSeen = true; // read in the chat itself
    }
  }

  function emptyBox(chatId) {
    drafts.delete(chatId);
    const box = document.getElementById(BOX);
    if (box === null || shownChat !== chatId) return;
    box.value = "";
    fitInput(box);
  }

  async function ask() {
    const chatId = shownChat;
    const text = (drafts.get(chatId) ?? "").trim();
    if (chatId === null || text === "" || isSending) return;
    [isSending, problem] = [true, null];
    redraw();
    // Its length tells which turn the answer belongs to, and a message must not end plan mode.
    const chat = await api.get(url(chatId));
    const planMode = chat.ok && isPlanMode(planModeOf(chatId), chat.data);
    const reply = chat.ok ? await api.send("POST", `${url(chatId)}/messages`, { text, planMode }) : chat;
    isSending = false;
    if (reply.ok) {
      talks.set(chatId, { text, turn: chat.data.turns.length, answered: null, isSeen: false });
      if ((drafts.get(chatId) ?? "").trim() === text) emptyBox(chatId); // else the user has typed on
    } else problem = { chatId, text: notAskedText(reply) };
    redraw();
    if (reply.ok) await refresh();
  }

  function askHtml({ chatId, title }, chats) {
    const isAnswering = chats.find(({ id }) => id === chatId)?.state === "answering";
    const talk = talks.get(chatId);
    const isWaiting = isSending || isAnswering || talk?.answered === null;
    const said = problem?.chatId === chatId ? problem.text : null;
    // It was asked something else, in the chat.
    const note = isAnswering && talk?.answered !== null ? "The Lead is writing in this chat." : null;
    return `<div class="office-talk" aria-live="polite">${talk === undefined ? "" : talkHtml(talk)}</div>
      <div data-key="ask-${escapeHtml(chatId)}">
        <label for="${BOX}" class="part-title office-label">Ask about “${escapeHtml(title)}”</label>
        <textarea id="${BOX}" data-about="${escapeHtml(title)}" rows="2" maxlength="1000" placeholder="How far is it? Why does it take so long?" class="field field-area">${escapeHtml(drafts.get(chatId) ?? "")}</textarea>
        ${said === null ? "" : `<p role="alert" class="field-problem">${escapeHtml(said)}</p>`}
        ${note === null ? "" : `<p class="office-quiet">${note}</p>`}
        <div class="office-foot">
          <button type="button" data-action="office-chat" data-chat-id="${escapeHtml(chatId)}" class="btn btn-sm btn-quiet">Open the chat</button>
          <button type="button" data-action="office-ask" aria-disabled="${isWaiting}" class="btn btn-sm">Ask the Lead</button>
        </div>
      </div>`;
  }

  // By its chat, because a new version of a plan is another run. A plan that is typed about stays, also when it has
  // left the list: else the rest of the sentence would go to the Lead of another plan.
  function askedAbout(asked, chats) {
    const again = asked.find(({ chatId }) => chatId === picked?.chatId);
    if (again !== undefined) return again;
    const isTyped = picked !== null && (drafts.get(picked.chatId) ?? "").trim() !== "";
    return isTyped && chats.some(({ id }) => id === picked.chatId) ? picked : asked[0];
  }

  function leadCard({ runs, plans, heads, chats, busy, look }) {
    const lines = planLines(plans);
    const asked = lines.filter(({ chatId }) => chatId !== null);
    const shown = askedAbout(asked, chats);
    shownChat = shown?.chatId ?? null;
    if (talks.get(shownChat)?.answered) talks.get(shownChat).isSeen = true;
    const planHtml = (line) => {
      const { runId, chatId, title, text: about, state } = line;
      const isChoice = asked.length > 1 && chatId !== null;
      const button = `data-action="office-plan" data-chat-id="${escapeHtml(chatId ?? "")}" data-title="${escapeHtml(title)}" aria-pressed="${line === shown}"`;
      return `${lineHtml({ key: runId, title, about, state }, isChoice ? button : null)}${callHtml(heads, runId, busy)}`;
    };
    const work = leadWork(runs, plans, chats);
    const isCalling = heads.some(({ card }) => needsUser(card));
    const isEmpty = lines.length === 0 && work.length === 0;
    return cardHtml({
      ...{ key: "lead", name: "The Lead", look },
      sign: faceHtml("Lead"),
      body: isEmpty
        ? `<p class="step-says">Say what you want to build, and the Lead makes a plan for it.</p>
          <button type="button" data-action="nav-home" class="btn btn-main office-new">New chat</button>`
        : `${workHtml(work, isCalling)}
          ${lines.length === 0 ? "" : `<h3 class="part-title">${lines.length === 1 ? "The plan" : "The plans"}</h3>${lines.map(planHtml).join("")}`}
          ${shown === undefined ? "" : askHtml(shown, chats)}`,
    });
  }

  const pick = (chatId, title) => (picked = { chatId, title });
  document.addEventListener("focusin", ({ target }) => {
    if (target.id === BOX) pick(shownChat, target.dataset.about);
  });
  document.addEventListener("input", ({ target }) => {
    if (target.id !== BOX) return;
    drafts.set(shownChat, target.value);
    fitInput(target);
    if (problem === null) return;
    problem = null; // it was about the text before
    redraw();
  });
  document.addEventListener("keydown", (e) => {
    if (e.target.id !== BOX || e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    void ask();
  });

  return {
    follow,
    shownChat: () => shownChat,
    // An answer that the user has not seen, because the card is closed.
    hasNews: () => [...talks.values()].some(({ answered, isSeen }) => answered !== null && !isSeen),
    // `picked`: a step with its desk, or the name of a station.
    html: (picked, view) =>
      picked === "lead"
        ? leadCard(view)
        : typeof picked === "string"
          ? stationCard(picked, view)
          : stepCard(picked, view),
    actions: [
      ["office-ask", () => void ask()],
      [
        "office-plan",
        (el) => {
          pick(el.dataset.chatId, el.dataset.title);
          redraw();
        },
      ],
    ],
  };
}
