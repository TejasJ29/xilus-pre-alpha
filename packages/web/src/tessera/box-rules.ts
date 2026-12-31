// The rules of the list above the message box, apart from the page so that they can be tested: what opens it, what
// a key does while it is there, and where it stands. box-list.js draws it.

// Only typing opens the list, not a text that is pasted, dropped or brought back. `inputType`: what the browser
// calls the change; made-up events of an extension have none.
const TYPING = /^(?:insert(?:Text|CompositionText|ReplacementText)|delete\w*Backward)$/;
export const isTyping = (inputType: string | undefined): boolean => TYPING.test(inputType ?? "");

type Press = Pick<KeyboardEvent, "key" | "isComposing" | "shiftKey" | "altKey" | "ctrlKey" | "metaKey">;
export type ListKey = "choose" | "wait" | "close" | "up" | "down";

// `count`: how many rows there are, or null while the files are still on their way. Null: not for the list, so the
// message box gets the key, and there Enter sends.
export function listKey(press: Press, count: number | null): ListKey | null {
  const { key, isComposing, shiftKey, altKey, ctrlKey, metaKey } = press;
  // While a word is being composed (for example in Hindi or Japanese), the keys are about that word.
  if (isComposing) return null;
  if (key === "Escape") return "close";
  // Only something to read, such as why there are no files: the message can go out.
  if (count === 0) return null;
  const isAlone = !shiftKey && !altKey && !ctrlKey && !metaKey;
  // Also with Ctrl, which sends too where there is no list. Only Shift and Enter is a new line.
  if ((key === "Enter" && !shiftKey) || (key === "Tab" && isAlone)) return count === null ? "wait" : "choose";
  if (!isAlone || count === null) return null;
  return key === "ArrowUp" ? "up" : key === "ArrowDown" ? "down" : null;
}

export const GAP = 6; // between the list and the message box
const EDGE = 8; // what stays free at the edge of the window
const ENOUGH = 200; // with so much room above the box, the list opens there

// Above the message box, or below it where there is hardly any room above. `room`: how high it can be there.
// `seen`: the part of the window that can be seen, without what a keyboard on the screen covers.
export function placeOf(
  box: { top: number; bottom: number },
  seen: { offsetTop: number; height: number },
): { isAbove: boolean; room: number } {
  const above = box.top - seen.offsetTop - GAP - EDGE;
  const below = seen.offsetTop + seen.height - box.bottom - GAP - EDGE;
  const isAbove = above >= Math.min(below, ENOUGH);
  return { isAbove, room: Math.max(isAbove ? above : below, 0) };
}
