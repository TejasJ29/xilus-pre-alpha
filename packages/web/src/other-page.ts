// The app has two pages for the same work: Tessera and Studio. Each has a link to the other one, and the
// user stays signed in. Both read the token from this tab's own storage (token.ts), so in the same tab a
// plain link is enough, and the token does not show up when the mouse is over it.
import { currentToken } from "./token.ts";

export const TESSERA = "/";
export const STUDIO = "/studio.html";

// Null: the browser can simply follow the link. A new tab does not have the storage of this one, and the
// browser may refuse to store anything. Then the token goes along in the part after "#", as in the
// terminal's link: it is never sent anywhere, and the other page takes it out of the address at once.
export function addressWithToken(
  path: string,
  { token, isStored }: { token: string | null; isStored: boolean },
  isNewTab: boolean,
): string | null {
  return token === null || (isStored && !isNewTab) ? null : `${path}#token=${token}`;
}

type Click = Pick<MouseEvent, "button" | "ctrlKey" | "metaKey" | "shiftKey" | "preventDefault">;

// Without a link to follow, such as from the search.
export function goToOtherPage(path: string): void {
  location.assign(addressWithToken(path, currentToken(), false) ?? path);
}

// For `click` (also from the keyboard) and `auxclick` (the middle button) of such a link.
export function openOtherPage(event: Click, path: string): void {
  if (event.button > 1) return; // the right button only opens the browser's menu
  const isNewTab = event.button === 1 || event.ctrlKey || event.metaKey || event.shiftKey;
  const address = addressWithToken(path, currentToken(), isNewTab);
  if (address === null) return;
  event.preventDefault();
  if (isNewTab) window.open(address, "_blank", "noopener");
  else location.assign(address);
}
