/* global document, CSS */
// What can be done in the office: press somebody to see its card, ask the Lead, and go to a plan or a chat. The room
// is in office.js, the cards are in office-cards.js.
import { createAsker } from "./office-activity.ts";
import { createOfficeCards } from "./office-cards.js";
import { drawOffice, findWorker, showActivity } from "./office.js";

const BUTTONS = '[data-action="office-pick"]';
const isOpen = () => document.getElementById("office") !== null;

// `redraw`: draws the page again, `openStep`: brings the user to a step in its plan.
export function createOffice({ api, openChat, openStep, planModeOf, isUnseen, refresh, redraw }) {
  let selected = null; // the key of a step, or "lead", "check", "review"
  const redrawIfOpen = () => isOpen() && redraw();
  const cards = createOfficeCards({ api, planModeOf, isUnseen, refresh, redraw: redrawIfOpen });

  // What everybody does right now is asked for only while the office is on the screen.
  const askActivity = createAsker(
    async () => {
      const reply = await api.get("/api/activity");
      if (reply.ok) showActivity(reply.data);
    },
    () => api !== null && isOpen() && !document.hidden,
  );

  const card = () => document.querySelector("#office-side .canvas-side");
  const buttonOf = (key) => document.querySelector(`#office ${BUTTONS}[data-office="${CSS.escape(key)}"]`);

  // Pressing it again, or the floor, closes its card. The keyboard goes into the card and back again.
  function pick(key, isByKey = false) {
    const before = selected;
    const wasInCard = card()?.contains(document.activeElement) ?? false;
    selected = key === before ? null : key;
    if (selected === before) return;
    redraw();
    if (selected === null) {
      if (wasInCard) buttonOf(before)?.focus({ preventScroll: true });
    } else if (isByKey || wasInCard) card()?.focus({ preventScroll: true });
  }

  function goTo(key) {
    const worker = findWorker(key);
    if (worker !== null) openStep(worker);
  }

  return {
    askActivity,
    close: () => pick(null),
    // The user reads there what the Lead has answered.
    isShowing: (chatId) => isOpen() && selected === "lead" && cards.shownChat() === chatId,
    // `data`: {runs, chats, busy, isLoaded}
    draw(mount, data) {
      cards.follow(data.chats);
      drawOffice(mount, { ...data, selected, cards, onPick: pick });
      askActivity();
    },
    actions: [
      ["office-pick", (el) => pick(el.dataset.office, el.matches(":focus-visible"))],
      ["office-close", () => pick(null)],
      ["office-open", (el) => goTo(el.dataset.office)],
      ["office-chat", (el) => openChat(el.dataset.chatId)],
      ...cards.actions,
    ],
  };
}
