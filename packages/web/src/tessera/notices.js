/* global document, window, Notification */
// Calls the user when something needs them and they look elsewhere: by the notifications of their computer if they
// want that, and always by the name and the picture of the tab. What is news is decided in news.ts.
import { readSaved, writeSaved } from "../studio/lib/saved.ts";
import { settingRow } from "./panel-parts.js";
import { callOf, knownFrom, newsOf, newsSince, titleOf } from "./news.ts";

const SAVED = "tessera-notices"; // "on", "off", or nothing: never asked
const canCall = () => "Notification" in window;
const isAway = () => document.hidden || !document.hasFocus();

// `isOpen`: is this what the user has in front of them. `show`: brings them there. `say`: a line on the page. `settled`: takes it away again.
export function createNotices({ isOpen, show, say, settled, redraw }) {
  const openedAt = new Date().toISOString();
  let known = null;
  let unseen = []; // new, and not looked at yet
  let isOffered = false;

  const isOn = () => canCall() && Notification.permission === "granted" && readSaved(SAVED) === "on";

  function drawTab() {
    // A chat with two things in it is still one place to go to.
    document.title = titleOf(new Set(unseen.map(({ chatId, runId }) => chatId ?? runId)).size);
    const icon = document.querySelector('link[rel="icon"]');
    const wanted = unseen.length > 0 ? "/favicon-call.svg" : "/favicon.svg";
    if (icon.getAttribute("href") !== wanted) icon.setAttribute("href", wanted);
  }

  function call(title, body, one) {
    try {
      const notice = new Notification(title, { body, icon: "/favicon.svg", tag: one?.key ?? "tessera" });
      notice.onclick = () => {
        window.focus();
        notice.close();
        if (one !== undefined) show(one);
      };
    } catch {
      // Some browsers have the name but refuse to make one. The tab still says it.
    }
  }

  // The user looks at the page again, or has opened something.
  function look() {
    if (isAway()) return;
    const rest = unseen.filter((one) => !isOpen(one));
    if (rest.length === unseen.length) return;
    unseen = rest;
    drawTab();
    redraw();
  }

  async function turn(on) {
    isOffered = false;
    if (on && canCall() && Notification.permission === "default") await Notification.requestPermission();
    const isAllowed = canCall() && Notification.permission === "granted";
    writeSaved(SAVED, on && isAllowed ? "on" : "off");
    if (on && isAllowed) call("Tessera", "This is how I call you when something needs you.");
    if (on && !isAllowed)
      say("Your browser does not allow it. Allow notifications for this page there first.");
    redraw();
  }

  window.addEventListener("focus", look);
  document.addEventListener("visibilitychange", look);

  return {
    look,
    // After each time the chats and plans were loaded.
    follow(runs, chats) {
      const news = newsOf(runs, chats);
      const fresh = known === null ? [] : newsSince(known, news, openedAt);
      known = knownFrom(runs, chats);
      const there = new Set(news.map(({ key }) => key));
      // What was settled meanwhile, perhaps on the other page, calls nobody any more.
      unseen = [
        ...unseen.filter(({ key }) => there.has(key)),
        ...fresh.filter((one) => isAway() || !isOpen(one)),
      ];
      drawTab();
      settled(({ key }) => there.has(key));
      const calls = fresh.filter((one) => unseen.includes(one));
      const text = callOf(calls);
      if (text === null) return;
      if (!isAway()) say(`${text.title}: ${text.body}`, calls[0]);
      else if (isOn()) call(text.title, text.body, calls[0]);
    },
    isUnseen: (id) => unseen.some(({ chatId, runId }) => chatId === id || runId === id),
    // Once the agents begin, the user has time to look away: the right moment to ask, and the only one.
    offer() {
      isOffered = canCall() && Notification.permission === "default" && readSaved(SAVED) === null;
    },
    barHtml: () =>
      isOffered
        ? `<div role="region" aria-label="Notifications" class="bar"><p class="min-w-0">You can look away now. Shall Tessera call you when it needs you?</p><span class="flex shrink-0 gap-1"><button type="button" data-action="notices" data-on="no" class="btn btn-sm btn-quiet">Not now</button><button type="button" data-action="notices" data-on="yes" class="btn btn-sm">Call me</button></span></div>`
        : "",
    settingHtml() {
      if (!canCall()) return "";
      const isBlocked = Notification.permission === "denied";
      const text = isBlocked
        ? "Your browser blocks them for this page. Allow them there, beside the address, and load the page again."
        : "A notification of your computer when a step needs you, a plan is ready or the Lead has answered, and you look at something else.";
      return settingRow(
        "Call me",
        text,
        `<button type="button" role="switch" aria-checked="${isOn()}" aria-label="Call me" data-action="notices" data-on="${isOn() ? "no" : "yes"}" ${isBlocked ? "disabled" : ""} class="switch"></button>`,
      );
    },
    actions: [["notices", ({ dataset: { on } }) => void turn(on === "yes")]],
  };
}
