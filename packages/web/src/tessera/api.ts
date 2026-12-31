// Requests to the local server for the Tessera screen, and the live connection that tells it when to
// ask again. The server decides everything; the screen only shows it and sends the user's decisions.
import { parseEventList, type AppEvent } from "../events.ts";
import { delayAfterDrop, FIRST_DELAY_MS, nextDelay, withJitter } from "../reconnect.ts";
import { createSseParser } from "../sse.ts";
import { OLD_LINK_TEXT } from "../token.ts";
import { inLocalTime } from "./allowance.ts";

// `body`: all the server said about a refusal, for example at which field the problem is.
export type Reply =
  { ok: true; data: unknown } | { ok: false; status: number; error: string; body?: unknown };
export type Connection = "connected" | "reconnecting" | "rejected";

export type Api = {
  get: (path: string) => Promise<Reply>;
  bytes: (path: string) => Promise<ArrayBuffer | null>; // null: it could not be loaded
  // `timeoutMs`: for the few requests whose answer can take long.
  send: (method: "POST" | "PUT", path: string, body?: unknown, timeoutMs?: number) => Promise<Reply>;
};

const REQUEST_TIMEOUT_MS = 30_000;

function errorText(status: number, body: unknown): string {
  if (status === 401) return OLD_LINK_TEXT;
  const error = (body as { error?: unknown } | null)?.error;
  return typeof error === "string" ? inLocalTime(error) : `The server answered ${status}.`;
}

export function createApi(token: string): Api {
  async function request(
    method: string,
    path: string,
    body?: unknown,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<Reply> {
    try {
      const res = await fetch(path, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const data: unknown = await res.json().catch(() => null);
      return res.ok
        ? { ok: true, data }
        : { ok: false, status: res.status, error: errorText(res.status, data), body: data };
    } catch {
      return { ok: false, status: 0, error: "Could not reach the app. Is it still running?" };
    }
  }
  return {
    get: (path) => request("GET", path),
    async bytes(path) {
      try {
        const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
        const res = await fetch(path, { headers: { Authorization: `Bearer ${token}` }, signal });
        return res.ok ? await res.arrayBuffer() : null;
      } catch {
        return null;
      }
    },
    send: (method, path, body = {}, timeoutMs) => request(method, path, body, timeoutMs),
  };
}

// Follows the server's event stream for as long as the page is open. `onChange` is called when
// something happened, and after every reconnect, because events may have been missed: then without any.
export function followEvents(
  token: string,
  onChange: (events?: AppEvent[]) => void,
  onConnection: (connection: Connection) => void,
): void {
  const headers = { Authorization: `Bearer ${token}` };
  let lastId: number | null = null;

  async function readStream(onOpen: () => void): Promise<"rejected" | "dropped"> {
    if (lastId === null) {
      const latest = await fetch("/api/events?latest=1", { headers });
      if (latest.status === 401) return "rejected";
      const events = latest.ok ? parseEventList(await latest.json()) : null;
      if (events === null) return "dropped";
      lastId = events.at(-1)?.id ?? 0;
    }
    const res = await fetch(`/api/events/stream?afterId=${lastId}`, { headers });
    if (res.status === 401) return "rejected";
    if (!res.ok || res.body === null) return "dropped";
    onOpen();
    onChange();
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    const parser = createSseParser();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return "dropped";
      const { events, overflow } = parser.push(value);
      for (const event of events) lastId = Math.max(lastId, event.id);
      if (events.length > 0) onChange(events);
      if (overflow) {
        await reader.cancel();
        return "dropped";
      }
    }
  }

  async function run(): Promise<void> {
    let delay = FIRST_DELAY_MS;
    for (;;) {
      let openedAt: number | null = null;
      const end = await readStream(() => {
        openedAt = Date.now();
        onConnection("connected");
      }).catch(() => "dropped" as const);
      onConnection(end === "rejected" ? "rejected" : "reconnecting");
      if (end === "rejected") return; // only the new link from the terminal helps
      delay = delayAfterDrop(delay, openedAt === null ? null : Date.now() - openedAt);
      await new Promise((resolve) => setTimeout(resolve, withJitter(delay)));
      delay = nextDelay(delay);
    }
  }
  void run();
}
