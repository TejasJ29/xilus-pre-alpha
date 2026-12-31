/* global document, window, performance, requestAnimationFrame, cancelAnimationFrame, setTimeout, clearTimeout, ResizeObserver */
// The office: everybody who works for the user, in one room. A figure sits at a desk while it builds, carries its
// work to the checks, to the reviewer and to the Lead, comes to the user when it needs them, and lays a tile on the
// wall when its step is done. Above it stands what it does right now.
//
// It is made to cost little: with nobody at work and nobody walking no picture is painted at all, and neither
// while the page cannot be seen. The rules are in office-rules.ts and office-people.ts, the painting in
// office-draw.js, the words in office-html.js and office-bubbles.js.
import { draw } from "./draw.js";
import { isActiveState, isReducedMotion, MOODS } from "./design.js";
import { inOneWord, isAsking, saidNow, sayingOf } from "./office-activity.ts";
import { createBubbles } from "./office-bubbles.js";
import {
  HALF,
  MARGIN,
  paintAbove,
  paintBench,
  paintDesk,
  paintFigure,
  paintLaying,
  paintLight,
  paintPieces,
  paintStill,
  paintWord,
  projection,
  takeLook,
  tileColor,
  WALL,
} from "./office-draw.js";
import {
  EMPTY,
  leadRowHtml,
  moreHtml,
  nameOf,
  rowHtml,
  SHELL,
  signHtml,
  stationHtml,
  tagHtml,
} from "./office-html.js";
import { leadWork, lyingAt } from "./office-lead.ts";
import { createPeople, isPlaced, LAY_MS } from "./office-people.ts";
import {
  isSameRoom,
  officeText,
  plansAtWork,
  plansInMain,
  roomFor,
  seatWorkers,
  spotOf,
  waveLight,
  waveTime,
} from "./office-rules.ts";
import { needsUser } from "./step-parts.js";

const NARROW = 640; // below this the names stand in a list under the picture
const LEAST_SIZE = 0.66; // and also in a room so small that they would cover each other
const TIGHT_SIZE = 1.15; // in a smaller one there are only a few words at the desks and above the heads
const FRAME_MS = 8.5; // a screen with more pictures in a second than this gets every second one
const CALM_MS = 28; // the rest before the next picture when the user is elsewhere: about 30 in a second
const FLOAT_MS = 60; // and when only a sign floats: about 15
const REST_MS = 30_000; // so long a sign floats after the last news; then it stands still
const WORD_MS = 900;
const MOST_PIXELS = 3_200_000; // of the picture: more is not seen, but costs memory
const SLOW_MS = 9; // a picture that takes longer gets fewer pixels
const WAVE_WAIT_MS = 350; // the window of the last OK closes first

const people = createPeople(); // where every figure is and where it goes
const bubbles = createBubbles();
let plans = []; // {run, chatId}
let desks = []; // {key, card, run, chatId, place} or null
let left = 0; // steps without a desk
let heads = []; // cards of a whole plan: its start, and the last look at all of it
let doing = new Map(); // task id: what its agent did last, as the server says
let said = new Map(); // key: the text that stands above it now
let words = []; // tiles that fly from one to another
let lastWords = new Map(); // plan id: the newest message that was seen
let inMain = null; // ids of the plans that are in the user's project, as it was seen last
let wave = null; // {ids, begin}: plans that came into it just now. Their tiles light up once.
let room = null;
let scene = null; // {canvas, ctx, to, still, stillKey, onPage, ...}, only while the office is open
let quality = 1;
let isNarrow = false;
let over = ""; // the key of who is under the mouse
let shownOnce = false;
let last = null; // {mount, data}: what was drawn last

const STATION_NAMES = { lead: "The Lead", check: "The checks", review: "The reviewer" };

const find = (id) => document.getElementById(id);
const ratioOfScreen = () => window.devicePixelRatio || 1;
const clock = () => performance.now();

// ---------------------------------------------------------------------------------------------
// Who is busy
// ---------------------------------------------------------------------------------------------
const isAt = (place) => people.present().some((person) => isPlaced(person) && person.worker.place === place);
// Somebody has brought a step, or a whole plan is looked at before the last OK.
const isBusyAt = (place) => isAt(place) || lyingAt(place, plans).some(({ key }) => key === null);
const leadsWork = () => leadWork(last.data.runs, plans, last.data.chats);
const callOfLead = () => heads.find(({ card }) => needsUser(card));

const isWaiting = ({ worker: { run, card } }) => card.isPaused === true || isAsking(run, card);
const isBuilding = (person) =>
  isPlaced(person) &&
  person.worker.place === "desk" &&
  isActiveState(person.worker.card.state) &&
  !isWaiting(person);

// A new message flies from its writer to who it is for. `isQuiet`: they are old news.
function followWords(isQuiet) {
  const next = new Map();
  for (const { run } of plans) {
    const messages = run.plan.messages ?? [];
    const newest = Math.max(0, ...messages.map(({ id }) => id));
    const seen = lastWords.get(run.id);
    next.set(run.id, newest);
    if (seen === undefined || isQuiet) continue;
    const spot = (id) => {
      const worker = desks.find((one) => one?.run.id === run.id && one.card.id === id);
      const person = worker && people.get(worker.key);
      return person && !person.isAway ? person.at : room.stations.lead;
    };
    messages
      .filter(({ id }) => id > seen)
      .slice(-4)
      .forEach((message, index) => {
        const [from, to] = [spot(message.from), spot(message.to)];
        if (from !== to) words.push({ from, to, begin: clock() + index * 220 });
      });
  }
  lastWords = next;
}

// A plan comes into the user's project: that is seen once, and not for those that were there before.
function followMain({ runs, isLoaded }) {
  if (!isLoaded) return;
  const now = plansInMain(runs);
  const ids = inMain === null ? [] : now.filter((id) => !inMain.includes(id));
  inMain = now;
  if (ids.length > 0 && !isReducedMotion()) wave = { ids, begin: null };
}

const waveTiles = () =>
  desks.flatMap((worker, desk) => (wave !== null && wave.ids.includes(worker?.run.id) ? [desk] : []));
const isWaveOver = (now) => wave !== null && wave.begin !== null && now > wave.begin + waveTime(waveTiles());

// ---------------------------------------------------------------------------------------------
// One picture
// ---------------------------------------------------------------------------------------------
const alphaNear = ({ x, y }) => Math.min(1, Math.hypot(x - room.door.x, y - room.door.y) / 0.9);
const callSign = ({ state }) =>
  state === "Blocked" ? { sign: "blocked", color: "rose" } : { sign: "needs", color: "amber" };

function aboveOf(person) {
  const { card, run, place } = person.worker;
  if (needsUser(card) && isPlaced(person)) return callSign(card);
  if (place === "desk") {
    if (card.isPaused) return { sign: "waiting", color: "grey" };
    // With room for words they say it.
    return isNarrow && isPlaced(person) && isAsking(run, card) ? { sign: "talk", color: "talk" } : null;
  }
  if (place === "out" || (place === "home" && person.isLaid)) return null;
  return { sign: null, color: tileColor(person.desk) }; // it carries its work
}

const moodOf = (person) =>
  person.legs.length > 0 || isWaiting(person) ? "idle" : (MOODS[person.worker.card.state] ?? "working");

// What stands still is painted again only when a light or a tile of the wall has changed.
function stillOf(lit) {
  const { canvas, to } = scene;
  const laid = desks.map((worker) => worker !== null && people.get(worker.key).isLaid);
  const stillKey = JSON.stringify([lit, laid]);
  if (scene.stillKey !== stillKey) {
    const spots = lit.map((desk) => room.desks[desk]);
    const { width, height } = canvas;
    scene.still = paintStill(scene.still, { ...{ width, height, to, room, laid }, lit: spots });
    scene.stillKey = stillKey;
  }
  return scene.still;
}

function paintPerson(person, time) {
  const { ctx, to } = scene;
  const { at, aside, legs, desk, gone, worker } = person;
  const isWalking = legs.length > 0;
  const spot = { x: at.x + aside.x, y: at.y + aside.y };
  const one = {
    ...{ ...spot, agent: worker.card.agent, mood: moodOf(person) },
    walk: isWalking && gone > 0 ? gone : null,
    isSeated: !isWalking && worker.place === "desk",
    alpha: isWalking ? alphaNear(at) : 1,
    offset: desk * 1.7,
  };
  const above = aboveOf(person);
  const paint = () => {
    paintFigure(ctx, to, one, time);
    if (above !== null) paintAbove(ctx, to, one, above, time);
  };
  return { at: spot, paint };
}

// `now`: null for a picture without any movement.
function paintAll(now) {
  const { ctx, to } = scene;
  const time = isReducedMotion() ? null : now;
  const everybody = people.present();
  const lit = everybody.filter(isBuilding).map(({ desk }) => desk);
  ctx.drawImage(stillOf(lit), 0, 0);
  for (const { index, begin } of people.laying())
    paintLaying(ctx, to, index, desks.length, Math.min(1, (now - begin) / LAY_MS));
  if (wave !== null && wave.begin !== null)
    for (const desk of waveTiles())
      paintLight(ctx, to, desk, desks.length, waveLight(desk, now - wave.begin));

  const { stations } = room;
  const own = (place, agent, isBusy) => {
    const at = { x: stations[place].x, y: stations[place].y - 0.85 };
    return { ...at, agent, mood: isBusy ? "reviewing" : "idle", walk: null, isSeated: true };
  };
  const [isChecking, isReviewing] = [isBusyAt("check"), isBusyAt("review")];
  const lead = own("lead", "Lead", leadsWork().length > 0);
  const reviewer = own("review", "Reviewer", isReviewing);
  const things = [
    {
      at: stations.check,
      paint: () => paintBench(ctx, to, stations.check, isChecking ? (time ?? 0) : null),
    },
    { at: stations.lead, paint: () => paintDesk(ctx, to, stations.lead, { isLead: true, isAwake: true }) },
    { at: stations.review, paint: () => paintDesk(ctx, to, stations.review, { isAwake: isReviewing }) },
    ...[lead, reviewer].map((one) => ({ at: one, paint: () => paintFigure(ctx, to, one, time) })),
    ...room.desks.map((at, desk) => ({
      at,
      paint() {
        const isAwake = lit.includes(desk);
        paintDesk(ctx, to, at, { isAwake });
        if (isAwake) paintPieces(ctx, to, at, (time ?? 3000) + desk * 1370);
      },
    })),
    ...everybody.map((person) => paintPerson(person, time)),
  ];
  things.sort((a, b) => a.at.x + a.at.y - (b.at.x + b.at.y));
  for (const { paint } of things) paint();
  const call = callOfLead();
  if (call !== undefined) paintAbove(ctx, to, lead, callSign(call.card), time);
  for (const { from, to: target, begin } of words)
    if (now > begin) paintWord(ctx, to, from, target, Math.min(1, (now - begin) / WORD_MS));
}

// ---------------------------------------------------------------------------------------------
// One picture after the other
// ---------------------------------------------------------------------------------------------
let frame;
let pause;
let costs = [];
let isTooSlow = false; // the picture has to become smaller
let paintedAt = 0;
let restAt = 0;
let placed = ""; // who is at its place

function stop() {
  cancelAnimationFrame(frame);
  clearTimeout(pause);
  [frame, pause] = [undefined, undefined];
}

function wake() {
  if (scene === null || document.hidden) return;
  stop();
  frame = requestAnimationFrame(tick);
}

// How soon something looks different. 0: with the next picture of the screen; null: nothing moves.
function nextIn(now) {
  if (isReducedMotion()) return null;
  if (people.isMoving() || words.length > 0 || wave !== null) return 0;
  const here = people.present();
  const isBusy = here.some(isBuilding) || isBusyAt("check") || isBusyAt("review") || leadsWork().length > 0;
  // As smooth as a walk, but only while the user is really here.
  if (isBusy) return document.hasFocus() ? 0 : CALM_MS;
  const isCalling = callOfLead() !== undefined || here.some((person) => aboveOf(person) !== null);
  return isCalling && now < restAt ? FLOAT_MS : null;
}

function tick(now) {
  frame = undefined;
  if (scene === null || document.hidden) return;
  if (now - paintedAt < FRAME_MS && now > paintedAt) {
    frame = requestAnimationFrame(tick);
    return;
  }
  paintedAt = now;
  if (isWaveOver(now)) {
    // A plan that is all done leaves the room when others go on.
    wave = null;
    return drawOffice(last.mount, last.data);
  }
  if (wave !== null) wave.begin ??= now + WAVE_WAIT_MS;
  if (isTooSlow || scene.screenRatio !== ratioOfScreen()) fit();
  people.step(now);
  words = words.filter(({ begin }) => now < begin + WORD_MS);
  const begin = clock();
  paintAll(now);
  watchCost(clock() - begin);
  // Who has just sat down says what it does, and who gets up stops saying it.
  const nowPlaced = placedKey();
  if (nowPlaced !== placed) speak();
  const wait = nextIn(now);
  if (wait === 0) frame = requestAnimationFrame(tick);
  else if (wait !== null) pause = setTimeout(() => (frame = requestAnimationFrame(tick)), wait);
}

const placedKey = () =>
  people
    .present()
    .filter(isPlaced)
    .map(({ key }) => key)
    .join();

// On a slow computer the picture gets a little less sharp instead of jerky.
function watchCost(cost) {
  costs.push(cost);
  if (costs.length < 40) return;
  const middle = costs.sort((a, b) => a - b)[20];
  costs = [];
  if (middle <= SLOW_MS || quality <= 0.5) return;
  quality *= 0.75;
  isTooSlow = true;
}

// ---------------------------------------------------------------------------------------------
// The picture in its place
// ---------------------------------------------------------------------------------------------
// As large as there is room for. Small rooms are not blown up without end.
function sizeIn(width, height, { side, under }) {
  const high = ((room.width + room.depth) * HALF) / 2;
  const across = (room.width + room.depth) * HALF;
  return Math.min(1.35, (width - side * 2) / across, (height - under) / (high + MARGIN.top));
}
const WIDE_EDGE = { side: MARGIN.side, under: MARGIN.bottom };
const NARROW_EDGE = { side: 6, under: 14 };

function fit() {
  isTooSlow = false;
  const view = find("office-view");
  const canvas = view.querySelector("canvas");
  const [width, height] = [view.clientWidth, view.clientHeight];
  if (width === 0 || height === 0) return;
  const edge = isNarrow ? NARROW_EDGE : WIDE_EDGE;
  const size = sizeIn(width, height, edge);
  const high = ((room.width + room.depth) * HALF) / 2 + MARGIN.top;
  const screenRatio = ratioOfScreen();
  const ratio = Math.min(screenRatio, 2, Math.sqrt(MOST_PIXELS / (width * height))) * quality;
  const place = {
    left: width / 2 + ((room.depth - room.width) * HALF * size) / 2,
    top: MARGIN.top * size + Math.max(0, (height - edge.under - high * size) / 2),
  };
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.imageSmoothingEnabled = false;
  view.style.setProperty("--room-size", size.toFixed(2));
  scene = {
    ...{ canvas, ctx, still: scene?.still ?? null, stillKey: "" },
    ...{ width, height, screenRatio },
    to: projection({ left: place.left * ratio, top: place.top * ratio, size: size * ratio }),
    onPage: projection({ ...place, size }),
  };
}

const isTight = () => scene.onPage.size < TIGHT_SIZE;
const isFitting = ({ clientWidth, clientHeight }) =>
  scene !== null &&
  scene.width === clientWidth &&
  scene.height === clientHeight &&
  scene.screenRatio === ratioOfScreen();

// Whose figure or desk is under the mouse.
function underMouse({ offsetX, offsetY }) {
  if (scene === null) return undefined;
  const { onPage } = scene;
  const near = [
    ...people.present().map(({ key, at }) => ({ key, at, up: 20 })),
    ...room.desks.map((at, desk) => ({ key: desks[desk]?.key, at, up: 10 })),
    ...Object.keys(STATION_NAMES).map((key) => ({ key, at: room.stations[key], up: 24 })),
  ]
    .filter(({ key }) => key !== undefined)
    .map(({ key, at, up }) => {
      const [x, y] = onPage(at.x, at.y, up);
      return { key, far: Math.hypot(x - offsetX, y - offsetY) };
    })
    .sort((a, b) => a.far - b.far)[0];
  return near !== undefined && near.far < 34 * Math.max(0.6, onPage.size) ? near.key : undefined;
}

// ---------------------------------------------------------------------------------------------
// Opening, leaving and looking away
// ---------------------------------------------------------------------------------------------
// It is told as well when the office is taken off the page. The room itself is watched and not the picture,
// because the picture changes its own size in a narrow window.
const watcher = new ResizeObserver(() => {
  const view = find("office-view");
  if (view === null) leave();
  else if (last !== null && !isFitting(view)) drawOffice(last.mount, last.data);
});

function open(mount) {
  mount.innerHTML = SHELL;
  leave();
  watcher.observe(find("office"));
  const view = find("office-view");
  const canvas = view.querySelector("canvas");
  canvas.addEventListener("click", (e) => last.data.onPick(underMouse(e) ?? null));
  const pointAt = (key) => {
    if (key === over) return;
    over = key;
    if (isTight()) speak();
    else showOver();
  };
  view.addEventListener("pointermove", (e) =>
    pointAt((e.target === canvas ? underMouse(e) : e.target.closest("[data-office]")?.dataset.office) ?? ""),
  );
  view.addEventListener("pointerleave", () => pointAt(""));
}

// The name, the sign and the bubble of who is pointed at get brighter together.
function showOver() {
  const view = find("office-view");
  view.dataset.over = over;
  for (const el of view.querySelectorAll("[data-office]"))
    el.classList.toggle("is-over", el.dataset.office === over);
}

// Another page is open: nothing of the picture stays in memory.
function leave() {
  stop();
  clearTimeout(sayTimer);
  watcher.disconnect();
  [scene, words, said, quality, costs, isTooSlow, over] = [null, [], new Map(), 1, [], false, ""];
  wave = null;
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) return stop();
  if (scene !== null) speak();
  wake();
});
window.addEventListener("focus", () => {
  restAt = clock() + REST_MS;
  wake();
});

// The browser was zoomed, or its window is on another screen now.
function watchRatio() {
  const isSame = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
  const change = () => {
    watchRatio();
    if (scene !== null && scene.canvas.isConnected) drawOffice(last.mount, last.data);
  };
  isSame.addEventListener("change", change, { once: true });
}
watchRatio();

// ---------------------------------------------------------------------------------------------
// What everybody does right now
// ---------------------------------------------------------------------------------------------
let sayTimer;
const always = (text) => ({ text, until: Infinity });
const ASK = "Ask the Lead";
const NEWS = "Has an answer for you";

// Its sign for the user comes to the same place, and its card beside it says the same.
const isLeadQuiet = () => callOfLead() !== undefined || (last.data.selected === "lead" && !isNarrow);

function leadSays() {
  const word = last.data.cards.hasNews() ? NEWS : leadsWork()[0]?.word;
  if (word !== undefined) return always(word);
  return plans.length === 0 ? null : always(ASK);
}

function sayings(now) {
  const all = new Map();
  for (const person of people.present()) {
    const { run, card, place } = person.worker;
    // A sign that calls the user stands where the words would be.
    if (!isPlaced(person) || place !== "desk" || needsUser(card) || card.isPaused) continue;
    all.set(person.key, sayingOf(run, card, doing.get(card.id), now));
  }
  all.set("check", isBusyAt("check") ? always("Runs the checks") : null);
  const isWhole = !isAt("review") && isBusyAt("review");
  const reads = isWhole ? "Reads the whole plan" : "Reads the change";
  all.set("review", isBusyAt("review") ? always(reads) : null);
  if (!isLeadQuiet()) all.set("lead", leadSays());
  return all;
}

// The place above the head of who says something.
function aboveHead(key) {
  const worker = desks.findIndex((one) => one?.key === key);
  const { x, y } = key in STATION_NAMES ? room.stations[key] : spotOf(room, "desk", worker);
  const isSeat = worker < 0 && key !== "check";
  const [px, py] = scene.onPage(x, isSeat ? y - 0.85 : y, 46);
  return { x: px, y: py };
}

function speak() {
  clearTimeout(sayTimer);
  placed = placedKey();
  const now = Date.now();
  const next = saidNow(said, sayings(now), now);
  said = next.said;
  if (next.again < Infinity) sayTimer = setTimeout(speak, Math.max(50, next.again - now));
  if (isNarrow) draw(find("office-list"), listHtml(last.data));
  const all = [...said].map(([key, { text }]) => {
    const worker = desks.find((one) => one?.key === key);
    const name = STATION_NAMES[key] ?? (worker ? nameOf(worker) : "");
    const isShort = isTight() && !isStation(key) && key !== over;
    const shown = isShort ? inOneWord(text) : text;
    return [key, { text: shown, name, isCall: [ASK, NEWS].includes(text), ...aboveHead(key) }];
  });
  bubbles.show(find("office-bubbles"), new Map(isNarrow ? [] : all));
  showOver();
}

// What the server says about everybody at work: {taskId, kind, file?, at}.
export function showActivity(list) {
  doing = new Map(list.map((one) => [one.taskId, one]));
  if (scene !== null && !document.hidden) speak();
}

// ---------------------------------------------------------------------------------------------
// Names, the list and the card of one step
// ---------------------------------------------------------------------------------------------
const at = (x, y, z = 0) => {
  const [px, py] = scene.onPage(x, y, z);
  return `translate:${Math.round(px)}px ${Math.round(py)}px`;
};

const seated = () => desks.flatMap((worker, desk) => (worker === null ? [] : [{ ...worker, desk }]));
const isStation = (key) => key !== null && key in STATION_NAMES;

function listHtml({ selected }) {
  const isCalling = callOfLead() !== undefined;
  const text = said.get("lead")?.text ?? "";
  const word = isCalling ? "Needs you" : text === ASK ? "Ask something" : text;
  return (
    leadRowHtml(selected === "lead", word, isCalling) +
    seated()
      .map((one) => rowHtml(one, one.key === selected, said.get(one.key)?.text))
      .join("") +
    moreHtml(left)
  );
}

// The button over a desk that never moves, as large as the desk and who sits there.
function stationTag(key, selected) {
  const { x, y } = room.stations[key];
  const { size } = scene.onPage;
  const [px, py] = scene.onPage(x, y);
  const box = [px - 48 * size, py - 64 * size, 112 * size, 92 * size].map(Math.round);
  const style = `translate:${box[0]}px ${box[1]}px;width:${box[2]}px;height:${box[3]}px`;
  const one = { key, name: STATION_NAMES[key], doing: said.get(key)?.text };
  return stationHtml(one, key === selected, style);
}

function tagsHtml({ selected }) {
  const { check, lead, review, you } = room.stations;
  const names = seated().map((one) => {
    const { x, y } = room.desks[one.desk];
    return tagHtml(one, one.key === selected, at(x, y + 0.5));
  });
  // On the edge of the wall, where neither a window nor a bubble is.
  const edge = WALL + 3 + SIGN_HIGH / scene.onPage.size;
  return (
    signHtml("Checks", at(check.x, 0, edge), "is-check") +
    signHtml("Lead", at(lead.x, 0, edge), "is-lead") +
    signHtml("Reviewer", at(review.x, 0, edge), "is-review") +
    signHtml("You", at(you.x, room.depth, -16), "is-front") +
    stationTag("lead", selected) +
    stationTag("check", selected) +
    stationTag("review", selected) +
    names.join("")
  );
}

const SIGN_HIGH = 18; // in pixels of the page, as its words
const CARD_WIDE = 360;
const MOST_ASIDE = 110;
// The card stands on the right. Is the one who was pressed under it, the room moves aside a little; and if that is
// not enough, the card stands on the left.
function cardPlace(key, desk) {
  const spot = isStation(key)
    ? aboveHead(key)
    : { x: scene.onPage(room.desks[desk].x, room.desks[desk].y)[0] };
  const covered = Math.round(spot.x + 32 - (scene.width - CARD_WIDE));
  if (isNarrow || covered <= 0) return { look: "", aside: 0 };
  return covered <= MOST_ASIDE ? { look: "", aside: covered } : { look: "is-left", aside: 0 };
}

function drawSide({ selected, isLoaded, cards, ...data }) {
  const picked = isStation(selected) ? selected : seated().find(({ key }) => key === selected);
  const { look, aside } = picked === undefined ? { look: "", aside: 0 } : cardPlace(selected, picked.desk);
  const isEmpty = desks.every((one) => one === null) && isLoaded;
  const card = picked === undefined ? "" : cards.html(picked, { ...data, plans, heads, look });
  draw(
    find("office-side"),
    (isNarrow ? "" : moreHtml(left)) + (isEmpty && picked === undefined ? EMPTY : "") + card,
  );
  find("office-view").style.translate = `${-aside}px 0`;
}

// `data`: {runs, chats, selected, busy, isLoaded, cards, onPick}. `selected`: the key of a step or of a station.
export function drawOffice(mount, data) {
  if (takeLook() && scene !== null) scene.stillKey = ""; // the room is painted in other colours now
  const isNew = find("office") === null;
  if (isNew) open(mount);
  last = { mount, data };
  const before = plans;
  followMain(data);
  plans = plansAtWork(data.runs, data.chats, wave?.ids);
  heads = plans.flatMap(({ run, chatId }) =>
    run.tasks.filter(({ kind }) => kind !== "task").map((card) => ({ card, run, chatId })),
  );
  // As long as the same plans go on, a step that is given up leaves its desk empty.
  const isSame = !isNew && before.every(({ run }) => plans.some((one) => one.run.id === run.id));
  const keys = desks.map((worker) => worker?.key ?? null);
  ({ desks, left } = seatWorkers(plans, keys, isSame ? desks.length : 0));
  const wanted = roomFor(Math.max(1, desks.length));
  const isNewRoom = isNew || !shownOnce || !isSameRoom(room, wanted);
  room = wanted;
  shownOnce ||= data.isLoaded;

  const { clientWidth, clientHeight } = mount;
  isNarrow = clientWidth < NARROW || sizeIn(clientWidth, clientHeight, WIDE_EDGE) < LEAST_SIZE;
  find("office").classList.toggle("is-narrow", isNarrow);
  const isFitted = isNewRoom || !isFitting(find("office-view"));
  if (isFitted) fit();
  if (scene === null) return;
  find("office").classList.toggle("is-tight", isTight());

  const isStill = isReducedMotion() || document.hidden;
  people.place(desks, room, clock(), isNewRoom || isStill);
  followWords(isNew || isStill);
  draw(find("office-tags"), isNarrow ? "" : tagsHtml(data));
  if (!isNarrow) draw(find("office-list"), "");
  drawSide(data);
  speak();
  // A canvas is empty after it got its size, so it is painted before the screen shows it.
  if (isFitted) paintAll(clock());
  if (isNewRoom && !isNew && !isStill)
    find("office-view").animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: "ease" });
  restAt = clock() + REST_MS;
  wake();
}

export const findWorker = (key) => desks.find((worker) => worker?.key === key) ?? null;

// For the top of the page: {text, waiting}: how many are at work, and how many steps wait for the user.
export function officeSummary(runs, chats) {
  const shown = plansAtWork(runs, chats);
  const workers = seatWorkers(shown).desks.filter((worker) => worker !== null);
  const waiting = shown.flatMap(({ run }) => run.tasks.filter(needsUser)).length;
  return { text: workers.length === 0 ? "" : officeText(workers), waiting };
}
