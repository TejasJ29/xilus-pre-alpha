// Parses the server's event stream ("data: <json>\n\n" blocks, ": ping" comments).
import { isEvent, type AppEvent } from "./events.ts";

// The server caps each event, so a block this large means something is wrong: stop collecting.
export const MAX_PENDING_CHARS = 2 * 1024 * 1024;

export type SseParser = {
  // Feed the next piece of text. overflow: the unfinished block grew past the cap; the caller
  // should drop the stream and reconnect (the parser has thrown the text away).
  push: (chunk: string) => { events: AppEvent[]; overflow: boolean };
};

function parseBlock(block: string): AppEvent | null {
  const data = block
    .split("\n")
    .filter((line) => line.startsWith("data:")) // comment lines (": ping") start with ":" and are skipped
    .map((line) => line.slice(5).replace(/^ /, ""))
    .join("\n");
  if (data === "") return null;
  try {
    const parsed: unknown = JSON.parse(data);
    return isEvent(parsed) ? parsed : null;
  } catch {
    return null; // a bad block must not stop the stream: skip it
  }
}

// One parser per stream. Each chunk is only searched once: `scanFrom` remembers how far the
// unfinished text has already been searched for the end of a block, so a big event arriving in
// many small chunks does not cost a full rescan per chunk.
export function createSseParser(maxPending = MAX_PENDING_CHARS): SseParser {
  let pending = "";
  let scanFrom = 0;
  let heldCR = false; // a "\r" at the end of a chunk may be half of a "\r\n" split across chunks

  function push(chunk: string) {
    let text = (heldCR ? "\r" : "") + chunk;
    heldCR = text.endsWith("\r");
    if (heldCR) text = text.slice(0, -1);
    pending += text.replace(/\r\n/g, "\n");

    const events: AppEvent[] = [];
    let start = 0; // where the next unconsumed block begins
    for (;;) {
      const end = pending.indexOf("\n\n", Math.max(scanFrom, start));
      if (end === -1) break;
      const event = parseBlock(pending.slice(start, end));
      if (event !== null) events.push(event);
      start = end + 2;
    }
    pending = pending.slice(start);
    // The last character may be the first half of the next "\n\n": search again from there.
    scanFrom = Math.max(0, pending.length - 1);

    if (pending.length > maxPending) {
      pending = "";
      scanFrom = 0;
      heldCR = false;
      return { events, overflow: true };
    }
    return { events, overflow: false };
  }

  return { push };
}
