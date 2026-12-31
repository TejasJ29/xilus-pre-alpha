// The shortcuts of the page. One list, so that what is shown in the settings is what works.
type Press = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">;
type Shortcut = { id: string; group: string; keys: string[]; text: string; code?: string };

export const SHORTCUTS: Shortcut[] = [
  { id: "search", group: "Go to", keys: ["Ctrl", "K"], text: "Search", code: "KeyK" },
  { id: "new", group: "Go to", keys: ["Alt", "N"], text: "New chat", code: "KeyN" },
  { id: "needs", group: "Go to", keys: ["Alt", "J"], text: "The next thing that needs you", code: "KeyJ" },
  { id: "before", group: "Go to", keys: ["Alt", "↑"], text: "The chat above", code: "ArrowUp" },
  { id: "after", group: "Go to", keys: ["Alt", "↓"], text: "The chat below", code: "ArrowDown" },
  { id: "canvas", group: "Go to", keys: ["Alt", "C"], text: "Canvas", code: "KeyC" },
  { id: "office", group: "Go to", keys: ["Alt", "O"], text: "Office", code: "KeyO" },
  { id: "decisions", group: "Go to", keys: ["Alt", "D"], text: "Decisions", code: "KeyD" },
  { id: "sidebar", group: "Go to", keys: ["Ctrl", "B"], text: "Fold or open the sidebar", code: "KeyB" },
  { id: "keys", group: "Go to", keys: ["Ctrl", "/"], text: "This list", code: "Slash" },
  { id: "", group: "In the message box", keys: ["Enter"], text: "Send" },
  { id: "", group: "In the message box", keys: ["Shift", "Enter"], text: "New line" },
  { id: "", group: "In the message box", keys: ["↑"], text: "Your earlier message, when the box is empty" },
  { id: "", group: "In the message box", keys: ["Esc"], text: "Stop the answer" },
  { id: "", group: "In the message box", keys: ["/"], text: "Commands, at the beginning of a message" },
  { id: "", group: "In the message box", keys: ["@"], text: "A file of the project, for the Lead" },
];

// By the place of the key, because Alt makes other letters of them on a Mac.
export function shortcutOf(press: Press): string | null {
  const { code, ctrlKey, metaKey, altKey, shiftKey } = press;
  if (shiftKey) return null;
  const isCtrl = (ctrlKey || metaKey) && !altKey;
  const isAlt = altKey && !ctrlKey && !metaKey; // Ctrl and Alt together type signs on many keyboards
  const found = SHORTCUTS.find(({ keys, ...one }) => {
    if (one.id === "") return false;
    const isKey = one.id === "search" ? press.key.toLowerCase() === "k" : one.code === code;
    return isKey && (keys[0] === "Ctrl" ? isCtrl : isAlt);
  });
  return found?.id ?? null;
}

const MAC_NAMES = new Map([
  ["Ctrl", "⌘"],
  ["Alt", "⌥"],
]);
export const keyNames = (keys: string[], isMac: boolean) =>
  isMac ? keys.map((key) => MAC_NAMES.get(key) ?? key) : keys;
