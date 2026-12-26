// Small choices kept in the browser: sizes of windows, less motion. The browser can refuse to store
// anything (privacy settings), and then the choice only lasts until the page is closed.
const memory = new Map<string, string>();

export function readSaved(key: string): string | null {
  try {
    return localStorage.getItem(key) ?? memory.get(key) ?? null;
  } catch {
    return memory.get(key) ?? null;
  }
}

export function writeSaved(key: string, value: string): void {
  memory.set(key, value);
  try {
    localStorage.setItem(key, value);
  } catch {
    // Only in memory then.
  }
}

// For this tab only: gone when it is closed.
export function readTab(key: string): string | null {
  try {
    return sessionStorage.getItem(key) ?? memory.get(key) ?? null;
  } catch {
    return memory.get(key) ?? null;
  }
}

export function writeTab(key: string, value: string): void {
  memory.set(key, value);
  try {
    sessionStorage.setItem(key, value);
  } catch {
    // Only in memory then.
  }
}
