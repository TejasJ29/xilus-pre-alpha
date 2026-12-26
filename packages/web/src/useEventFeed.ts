// Loads the newest events once, then follows the live stream, reconnecting if it drops.
// EventSource cannot send an Authorization header, so we read the stream with fetch.
import { useEffect, useState } from "react";
import { mergeEvents, parseEventList, type AppEvent, type FeedEvent } from "./events.ts";
import { delayAfterDrop, FIRST_DELAY_MS, nextDelay, withJitter } from "./reconnect.ts";
import { createSseParser } from "./sse.ts";

export type Status = "connected" | "reconnecting" | "rejected";

// The first load asks only for the newest events: the page keeps at most MAX_EVENTS (1000) anyway,
// and old history is not worth a long download. Everything after them comes over the stream.
const FIRST_LOAD = 500;

class RejectedError extends Error {}

async function fetchLatest(token: string, signal: AbortSignal): Promise<AppEvent[]> {
  const res = await fetch(`/api/events?latest=${FIRST_LOAD}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
  if (res.status === 401) throw new RejectedError();
  if (!res.ok) throw new Error("request failed");
  const events = parseEventList(await res.json());
  if (events === null) throw new Error("unexpected reply");
  return events;
}

export function useEventFeed(token: string | null): { events: FeedEvent[]; status: Status } {
  const [events, setEvents] = useState<FeedEvent[]>([]);
  const [status, setStatus] = useState<Status>("reconnecting");

  useEffect(() => {
    // eslint-disable-next-line security/detect-possible-timing-attacks -- this is a null check, not a secret comparison
    if (token === null) return;
    const abort = new AbortController();
    let lastId = 0; // newest event we have; 0 until the first load has worked
    let loaded = false;
    let delay = FIRST_DELAY_MS;
    let connectedAt: number | null = null; // when the current stream opened

    // One state update per batch of events, however many arrive together.
    const add = (incoming: AppEvent[]) => {
      if (incoming.length === 0) return;
      for (const event of incoming) lastId = Math.max(lastId, event.id);
      setEvents((current) => mergeEvents(current, incoming));
    };

    async function readStream(): Promise<void> {
      const res = await fetch(`/api/events/stream?afterId=${lastId}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: abort.signal,
      });
      if (res.status === 401) throw new RejectedError();
      if (!res.ok || res.body === null) throw new Error("stream failed");
      setStatus("connected");
      connectedAt = Date.now();
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      const parser = createSseParser();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        const { events: parsed, overflow } = parser.push(value);
        add(parsed);
        if (overflow) {
          // Far bigger than any real event: drop this stream and pick up again after lastId.
          await reader.cancel();
          throw new Error("stream block too large");
        }
      }
    }

    async function run() {
      while (!abort.signal.aborted) {
        try {
          // Only the first time: later reconnects carry on from lastId over the stream itself,
          // which sends everything newer than that.
          if (!loaded) {
            add(await fetchLatest(token!, abort.signal));
            loaded = true;
          }
          await readStream();
        } catch (err) {
          if (abort.signal.aborted) return;
          if (err instanceof RejectedError) {
            setStatus("rejected");
            return;
          }
        }
        setStatus("reconnecting");
        delay = delayAfterDrop(delay, connectedAt === null ? null : Date.now() - connectedAt);
        connectedAt = null;
        await new Promise((resolve) => setTimeout(resolve, withJitter(delay)));
        delay = nextDelay(delay);
      }
    }

    void run();
    return () => abort.abort();
  }, [token]);

  return { events, status };
}
