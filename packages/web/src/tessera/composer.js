/* global document, window, FileReader, createImageBitmap, Blob */
// What is around every message box: attached files, the choice of the AI, plan mode and the send button. The box
// itself belongs to the screen it is on. Only one of them is on screen at a time.
import { jobQuestionHtml } from "./connectors-view.js";
import { escapeHtml } from "./design.js";
import { MAX_BYTES, MAX_FILES, modelGroups, modelLabel, searchGroups, sizeText } from "./models.ts";

const RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]";
const ROUND = `flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-all duration-150 active:scale-90 ${RING}`;
const PILL = `inline-flex h-8 min-w-0 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors duration-150 ${RING}`;
const PLAN_LOOK = {
  true: "border-[#8B5CF6]/60 bg-[#8B5CF6]/20 text-[#DDD6FE]",
  false: "border-transparent text-[#A1A1AA] hover:bg-[#27272A] hover:text-[#F4F4F5]",
};
export const PLAN_MODE_HINT = "The Lead only writes the plan. Nothing is made until you press Use this plan.";

const planHtml = ({ isOn, action }) =>
  `<button id="plan-mode" type="button" data-action="${action}" aria-pressed="${isOn}" title="${PLAN_MODE_HINT}" class="${PILL} ${PLAN_LOOK[isOn]}"><i data-lucide="list-checks" class="h-3.5 w-3.5 shrink-0"></i><span class="truncate">Plan mode</span></button>`;

export function updatePlanMode(isOn) {
  const button = document.getElementById("plan-mode");
  if (button === null) return;
  button.setAttribute("aria-pressed", String(isOn));
  button.className = `${PILL} ${PLAN_LOOK[isOn]}`;
}

// `box`: the HTML of the message box. `plan`: {isOn, action}, or nothing where there is no plan mode.
export const composerHtml = ({ box, plan, send, stop, sendId = "chat-send", canSend = false }) => `
  <div id="composer" class="chat-composer relative rounded-[22px] border border-[#2A2A30] bg-[#151518]">
    <div id="composer-files" class="flex flex-wrap gap-2 px-3 pt-3 empty:hidden"></div>
    ${box}
    <div class="flex items-center gap-1 px-2 pb-2">
      <button type="button" data-action="attach" aria-label="Attach pictures or text files" title="Attach pictures or text files" class="${ROUND} text-[#A1A1AA] hover:bg-[#27272A] hover:text-[#F4F4F5]"><i data-lucide="plus" class="h-4.5 w-4.5"></i></button>
      ${plan ? planHtml(plan) : ""}
      <div id="model-slot" class="ml-auto min-w-0"></div>
      <button id="${sendId}" type="button" data-action="${send}" ${canSend ? "" : "disabled"} aria-label="Send" title="Send" class="${ROUND} bg-[#8B5CF6] text-white hover:bg-[#A78BFA] disabled:bg-[#27272A] disabled:text-[#71717A]"><i data-lucide="arrow-up" class="h-4.5 w-4.5"></i></button>
      ${stop ? `<button id="chat-stop" type="button" data-action="${stop}" aria-label="Stop the answer" title="Stop the answer" class="${ROUND} chat-stop hidden bg-[#F4F4F5] text-[#0A0A0B] hover:bg-white"><i data-lucide="square" class="h-3 w-3 fill-current"></i></button>` : ""}
    </div>
    <div id="composer-drop" class="pointer-events-none absolute inset-0 hidden items-center justify-center rounded-[22px] border-2 border-dashed border-[#8B5CF6] bg-[#151518]/95 text-sm font-medium text-[#DDD6FE]">Drop to attach</div>
  </div>`;

// A file in the box or in a message. `id`: to draw the small picture (see drawPictures).
export const fileHtml = ({ id, name, kind, size }, more = "") => `
  <span class="chat-file relative inline-flex max-w-56 items-center gap-2 rounded-xl border border-[#2E2E35] bg-[#1B1B1F] p-1.5 pr-3 text-left">
    ${kind === "image" ? `<canvas width="80" height="80" ${id ? `data-picture="${escapeHtml(id)}"` : ""} class="h-10 w-10 shrink-0 rounded-lg bg-[#27272A]" aria-hidden="true"></canvas>` : '<span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#27272A] text-[#A1A1AA]"><i data-lucide="file-text" class="h-4 w-4"></i></span>'}
    <span class="min-w-0"><span class="block truncate text-xs text-[#F4F4F5]">${escapeHtml(name)}</span><span class="block text-[11px] text-[#A1A1AA]">${escapeHtml(sizeText(size))}</span></span>${more}
  </span>`;

const pictures = new Map(); // id: the small picture, or a promise of it
const MAX_PICTURES = 60;

async function smallPicture(api, id) {
  const bytes = await api.bytes(`/api/attachments/${id}`);
  // Made small at once, so that big photos do not fill the memory.
  const options = { resizeHeight: 80, resizeQuality: "medium" };
  return bytes === null ? null : createImageBitmap(new Blob([bytes]), options).catch(() => null);
}

// On a canvas: the rules of the page allow no picture from anywhere but its own files.
export function drawPictures(api) {
  for (const canvas of document.querySelectorAll("canvas[data-picture]")) {
    const { picture: id } = canvas.dataset;
    delete canvas.dataset.picture;
    if (!pictures.has(id)) pictures.set(id, smallPicture(api, id));
    if (pictures.size > MAX_PICTURES) pictures.delete(pictures.keys().next().value);
    void Promise.resolve(pictures.get(id)).then((picture) => {
      if (!picture) return;
      const side = Math.min(picture.width, picture.height);
      const [x, y] = [(picture.width - side) / 2, (picture.height - side) / 2];
      canvas.getContext("2d").drawImage(picture, x, y, side, side, 0, 0, 80, 80);
    });
  }
}

const toBase64 = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

const UPLOAD_LIMIT_MS = 60_000;

// `keyOf`: the chat whose message box is on screen; `roleOf`: "lead" or "chat", or null where nobody answers.
// `onFiles`: the send button may have to change.
export function createComposer({ api, connectors, paint, toast, keyOf, roleOf, onFiles }) {
  const files = new Map(); // key of a chat: what is attached there and not sent
  const menu = { isOpen: false, search: "" };
  const of = (key = keyOf()) => files.get(key) ?? [];

  function drawFiles() {
    const mount = document.getElementById("composer-files");
    if (mount === null) return;
    mount.innerHTML = of()
      .map((file, index) =>
        fileHtml(
          file,
          `${file.id ? "" : '<span class="chat-uploading absolute inset-0 rounded-xl" role="status"><span class="sr-only">Uploading</span></span>'}<button type="button" data-action="detach" data-index="${index}" aria-label="${escapeHtml(`Remove ${file.name}`)}" class="absolute -top-1.5 -right-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-[#3F3F46] bg-[#27272A] text-[#F4F4F5] hover:bg-[#3F3F46] ${RING}"><i data-lucide="x" class="h-3 w-3"></i></button>`,
        ),
      )
      .join("");
    paint();
    drawPictures(api);
    onFiles();
  }

  async function add(list) {
    const key = keyOf();
    for (const file of list) {
      const problem =
        of(key).length >= MAX_FILES
          ? `Up to ${MAX_FILES} files go with one message.`
          : file.size > MAX_BYTES
            ? `${file.name} is too big. A picture can be up to 5 MB.`
            : null;
      if (problem !== null) {
        toast(problem);
        continue;
      }
      const kind = file.type.startsWith("image/") ? "image" : "text";
      const entry = { id: null, name: file.name || "picture.png", kind, size: file.size };
      files.set(key, [...of(key), entry]);
      drawFiles();
      let reply;
      try {
        const body = { name: entry.name, data: await toBase64(file) };
        reply = await api.send("POST", "/api/attachments", body, UPLOAD_LIMIT_MS);
      } catch {
        reply = { ok: false, error: "it could not be read" };
      }
      if (reply.ok) Object.assign(entry, reply.data);
      else {
        // It can have moved to another key: a new chat that has begun meanwhile.
        for (const [at, there] of files)
          files.set(
            at,
            there.filter((one) => one !== entry),
          );
        toast(`${entry.name} was not attached: ${reply.error}`);
      }
      drawFiles();
    }
  }

  function pickFiles() {
    const input = document.createElement("input");
    Object.assign(input, { type: "file", multiple: true });
    input.addEventListener("change", () => void add([...input.files]));
    input.click();
  }

  // ---- the menu of models ----
  const rowHtml = ({ tool, model, name, isNow, asksFirst }) =>
    `<button type="button" data-action="model-choose" data-tool="${escapeHtml(tool)}" data-model="${escapeHtml(model)}" aria-pressed="${isNow}" class="model-row flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-[13px] ${isNow ? "text-[#F4F4F5]" : "text-[#D4D4D8]"} hover:bg-[#27272A] ${RING}">
      <span class="min-w-0 truncate">${escapeHtml(name)}</span>
      ${isNow ? '<i data-lucide="check" class="h-4 w-4 shrink-0 text-[#A78BFA]"></i>' : asksFirst ? '<span class="shrink-0 text-[11px] text-[#A1A1AA]">Asks you first</span>' : ""}
    </button>`;

  const groupHtml = ({ title, rows, problem }) => `<section aria-label="${escapeHtml(title)}" class="py-1">
      <h3 class="px-2.5 pt-1 pb-0.5 text-[11px] font-medium text-[#A1A1AA]">${escapeHtml(title)}</h3>
      ${rows.map(rowHtml).join("")}
      ${problem ? `<div class="flex items-center justify-between gap-3 px-2.5 py-1.5 text-xs text-[#A1A1AA]"><span class="min-w-0">${escapeHtml(`Not now: ${problem}.`)}</span><button type="button" data-action="open-connect" class="shrink-0 rounded-full border border-[#3F3F46] px-2.5 py-1 text-[11px] text-[#F4F4F5] hover:border-[#8B5CF6] ${RING}">Connect</button></div>` : ""}
    </section>`;

  const SEARCH_FROM = 10;
  function listHtml(view, role) {
    const groups = modelGroups(view, role);
    const found = searchGroups(groups, menu.search);
    if (groups.length === 0) return '<p class="p-3 text-xs text-[#A1A1AA]">Looking for your AIs...</p>';
    return found.length === 0
      ? '<p class="p-3 text-xs text-[#A1A1AA]">No model has that name.</p>'
      : found.map(groupHtml).join("");
  }

  function menuHtml(role) {
    const { view, problems, sending } = connectors.state;
    if (view === null) return '<p class="p-3 text-xs text-[#A1A1AA]">Looking for your AIs...</p>';
    const question = jobQuestionHtml(role, connectors.state);
    if (question) return `<div class="px-1 pb-1">${question}</div>`;
    const count = modelGroups(view, role).reduce((sum, { rows }) => sum + rows.length, 0);
    const why = problems.get(role);
    return `${count >= SEARCH_FROM ? `<input id="model-search" type="search" value="${escapeHtml(menu.search)}" placeholder="Search models" aria-label="Search models" class="mb-1 w-full rounded-lg border border-[#2E2E35] bg-[#111113] px-2.5 py-2 text-[13px] text-[#F4F4F5] placeholder-[#8A8A93] ${RING}" />` : ""}
      <div id="model-list" class="max-h-72 overflow-y-auto">${listHtml(view, role)}</div>
      ${sending.has(role) ? '<p role="status" class="px-2.5 py-2 text-xs text-[#C4B5FD]">One moment, the app checks whether it can work...</p>' : ""}
      ${why ? `<p role="alert" class="px-2.5 py-2 text-xs text-[#FCA5A5]">${escapeHtml(why)}</p>` : ""}
      ${role === "lead" ? '<p class="border-t border-[#2E2E35] px-2.5 pt-2 pb-1 text-[11px] leading-snug text-[#A1A1AA]">Who you choose leads all your chats and makes the plans.</p>' : ""}`;
  }

  let shown = "";
  function drawModel() {
    const slot = document.getElementById("model-slot");
    const role = roleOf();
    if (slot === null || role === null) return;
    const { text, problem } = modelLabel(connectors.state.view, role);
    const html = `<button id="model-button" type="button" data-action="model-menu" aria-haspopup="dialog" aria-expanded="${menu.isOpen}" title="${escapeHtml(problem ? `It cannot answer now: ${problem}` : "Choose who answers")}" class="${PILL} max-w-full border-transparent text-[#D4D4D8] hover:bg-[#27272A] hover:text-[#F4F4F5]">
        ${problem ? '<span class="h-1.5 w-1.5 shrink-0 rounded-full bg-[#F59E0B]"></span><span class="sr-only">Cannot answer now.</span>' : ""}<span class="truncate">${escapeHtml(text)}</span><i data-lucide="chevron-down" class="h-3.5 w-3.5 shrink-0 text-[#A1A1AA]"></i></button>
      ${menu.isOpen ? `<div id="model-menu" role="dialog" aria-label="Choose who answers" class="chat-menu absolute right-2 bottom-12 z-30 w-[min(20rem,calc(100%-1rem))] rounded-2xl border border-[#2E2E35] bg-[#1B1B1F] p-1.5 shadow-2xl">${menuHtml(role)}</div>` : ""}`;
    // The frame of a screen is made anew at times, and then the slot is empty.
    if (html === shown && slot.childElementCount > 0) return;
    const isGrowing = slot.querySelector("#model-menu") !== null;
    const top = document.getElementById("model-list")?.scrollTop ?? 0;
    const { activeElement: at } = document;
    const had = slot.contains(at) ? { id: at.id, model: at.dataset.model } : null;
    shown = html;
    slot.innerHTML = html;
    if (isGrowing) document.getElementById("model-menu")?.classList.remove("chat-menu"); // it is open already
    document.getElementById("model-list")?.scrollTo(0, top);
    attachSearch(role);
    paint();
    if (had === null) return;
    const same = [...slot.querySelectorAll("button, input")].find((el) =>
      had.id ? el.id === had.id : el.dataset.model === had.model,
    );
    (same ?? document.getElementById("model-button")).focus();
  }

  function attachSearch(role) {
    const input = document.getElementById("model-search");
    // Only the list is drawn anew, so the box and its cursor stay.
    input?.addEventListener("input", () => {
      menu.search = input.value;
      document.getElementById("model-list").innerHTML = listHtml(connectors.state.view, role);
      paint();
    });
  }

  function openMenu() {
    Object.assign(menu, { isOpen: true, search: "" });
    void connectors.refresh();
    drawModel();
    const first = '#model-search, #model-menu [aria-pressed="true"], #model-menu button';
    document.querySelector(first)?.focus({ preventScroll: true });
  }

  function closeMenu({ toButton = false } = {}) {
    if (!menu.isOpen) return;
    menu.isOpen = false;
    const role = roleOf();
    if (connectors.state.asking?.role === role) connectors.actions["connector-cancel"]();
    drawModel();
    if (toButton) document.getElementById("model-button")?.focus();
  }

  async function chooseModel({ tool, model }) {
    const role = roleOf();
    const now = connectors.state.view.crew[role];
    if (now.tool === tool && now.model === model) return closeMenu({ toButton: true });
    // True once it is chosen. With a question first, the menu shows that.
    if (await connectors.choose(role, { tool, model })) closeMenu({ toButton: true });
  }

  document.addEventListener("click", (e) => {
    // The path, because the pressed element can be gone from the page by now.
    const isInside = e.composedPath().some((el) => el.id === "model-slot");
    if (!isInside) closeMenu();
  });
  document.addEventListener("keydown", (e) => {
    if (!menu.isOpen) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      return closeMenu({ toButton: true });
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = [...document.querySelectorAll("#model-menu .model-row")];
    if (rows.length === 0) return;
    e.preventDefault();
    const at = rows.indexOf(document.activeElement);
    const next = e.key === "ArrowDown" ? at + 1 : at < 0 ? rows.length - 1 : at - 1;
    rows.at(next % rows.length).focus();
  });

  // Dropping beside the box must not make the browser open the file in place of the app.
  let dragging = 0;
  const hasFiles = (e) => e.dataTransfer?.types.includes("Files");
  const showDrop = (isShown) => {
    const drop = document.getElementById("composer-drop");
    drop?.classList.toggle("hidden", !isShown);
    drop?.classList.toggle("flex", isShown);
  };
  window.addEventListener("dragenter", (e) => hasFiles(e) && ++dragging && showDrop(true));
  window.addEventListener("dragleave", (e) => {
    if (hasFiles(e) && --dragging <= 0) showDrop(false);
  });
  window.addEventListener("dragover", (e) => hasFiles(e) && e.preventDefault());
  window.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragging = 0;
    showDrop(false);
    if (document.getElementById("composer") !== null) void add([...e.dataTransfer.files]);
  });
  document.addEventListener("paste", (e) => {
    const pasted = [...(e.clipboardData?.files ?? [])];
    if (pasted.length === 0 || !e.target.closest?.("#composer")) return;
    e.preventDefault();
    void add(pasted);
  });

  return {
    actions: [
      ["attach", pickFiles],
      [
        "detach",
        (el) => {
          files.set(keyOf(), of().toSpliced(Number(el.dataset.index), 1));
          drawFiles();
          document.querySelector('#composer [data-action="attach"]')?.focus();
        },
      ],
      ["model-menu", () => (menu.isOpen ? closeMenu({ toButton: true }) : openMenu())],
      ["model-choose", (el) => void chooseModel(el.dataset)],
    ],
    // After the frame of a screen was made.
    attach() {
      drawFiles();
      shown = "";
      drawModel();
    },
    drawModel,
    files: () => of(),
    isUploading: () => of().some(({ id }) => id === null),
    // They went with a message. What was added since stays.
    take(key, sent) {
      const rest = of(key).filter((file) => !sent.includes(file));
      files.set(key, rest);
      drawFiles();
    },
    giveBack(key, unsent) {
      files.set(key, [...unsent, ...of(key)]);
      drawFiles();
    },
    move(from, to) {
      if (from === to) return;
      files.set(to, [...of(to), ...of(from)]);
      files.delete(from);
    },
  };
}
