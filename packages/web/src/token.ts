// The token arrives in the link's #fragment (never sent to servers). We keep it in memory
// and sessionStorage (so reload works), and remove it from the address bar.
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,200}$/;
const STORAGE_KEY = "acr-token";

// Shown when the server answers 401: each server start makes a new token, so the page's one is old.
export const OLD_LINK_TEXT =
  "The app was started again, or the link is old: open the new link printed in the terminal.";

export function tokenFromHash(hash: string): string | null {
  const value = new URLSearchParams(hash.replace(/^#/, "")).get("token");
  return value !== null && TOKEN_PATTERN.test(value) ? value : null;
}

// sessionStorage can be blocked (privacy settings): then the in-memory copy is all we have.
let memoryToken: string | null = null;

function readStored(): string | null {
  try {
    return sessionStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

// Has a side effect (clears the address bar), so call it once, at startup.
export function loadToken(): string | null {
  const fromHash = tokenFromHash(location.hash);
  if (fromHash !== null) {
    memoryToken = fromHash;
    try {
      sessionStorage.setItem(STORAGE_KEY, fromHash);
    } catch {
      // Storage blocked: reload will need the link again.
    }
    // Clear the address bar so the token is not left on screen. The browser's own list of visited
    // pages may still keep the link; it stops working when the app stops.
    history.replaceState(null, "", location.pathname + location.search);
    return fromHash;
  }
  const stored = memoryToken ?? readStored();
  return stored !== null && TOKEN_PATTERN.test(stored) ? stored : null;
}

// The new link pasted into the same tab only changes the #fragment, so the browser does not load the page
// again. Then we do: what was typed stays (tessera/drafts.ts).
export function reloadOnNewLink(): void {
  window.addEventListener("hashchange", () => {
    if (tokenFromHash(location.hash) !== null) location.reload();
  });
}

// The token of this page, and if this tab keeps it for the next page that is opened in it.
export function currentToken(): { token: string | null; isStored: boolean } {
  const stored = readStored();
  const token = memoryToken ?? stored;
  return { token, isStored: token !== null && stored === token };
}
