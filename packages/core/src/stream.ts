// Turns Claude Code's stream-json output (one JSON object per line) into events.
// Output arrives in chunks that can split a line anywhere, so we buffer
// until we see a newline before parsing.

export type ClaudeEvent = Record<string, unknown> & { type?: string };

export type LineSplitter = {
  push: (chunk: string) => ClaudeEvent[];
  flush: () => ClaudeEvent[];
  badLines: string[]; // the last few non-JSON lines, for debugging
  droppedLines: () => number; // lines thrown away for being too long
};

// One stream line may be at most this long (counted in characters, so a 1 MB line of
// UTF-8 is always caught). A longer line is dropped whole, so a runaway agent cannot
// make us hold an endless line in memory.
export const MAX_LINE_CHARS = 1024 * 1024;
const MAX_BAD_LINES = 20;
const MAX_BAD_LINE_CHARS = 1000;

export function createLineSplitter(maxLineChars = MAX_LINE_CHARS): LineSplitter {
  let buffer = "";
  // True while we are inside an over-long line: everything up to its newline is thrown away.
  let skipping = false;
  let dropped = 0;
  const badLines: string[] = [];

  function parse(line: string): ClaudeEvent[] {
    if (line.length > maxLineChars) {
      dropped++;
      return [];
    }
    const trimmed = line.trim();
    if (trimmed === "") return [];
    try {
      const value = JSON.parse(trimmed);
      // Only objects are events; anything else is noise we keep (a little of) for debugging.
      if (value && typeof value === "object" && !Array.isArray(value)) return [value];
    } catch {
      // fall through
    }
    badLines.push(trimmed.slice(0, MAX_BAD_LINE_CHARS));
    if (badLines.length > MAX_BAD_LINES) badLines.shift();
    return [];
  }

  return {
    badLines,
    droppedLines: () => dropped,
    push(chunk: string) {
      const events: ClaudeEvent[] = [];
      let start = 0;
      // Only the new chunk is searched for newlines, so a long unfinished line is not re-scanned.
      for (let nl = chunk.indexOf("\n"); nl !== -1; nl = chunk.indexOf("\n", start)) {
        const piece = chunk.slice(start, nl);
        start = nl + 1;
        if (skipping) {
          skipping = false; // the over-long line ends here; it was already counted
          continue;
        }
        const line = buffer + piece; // a trailing CR is removed by trim() in parse
        buffer = "";
        events.push(...parse(line));
      }
      if (!skipping) {
        buffer += chunk.slice(start);
        if (buffer.length > maxLineChars) {
          dropped++;
          buffer = "";
          skipping = true;
        }
      }
      return events;
    },
    flush() {
      const rest = buffer;
      buffer = "";
      skipping = false;
      return parse(rest);
    },
  };
}

// What we care about from a finished run.
export type RunSummary = {
  sessionId: string | null;
  resultText: string | null;
  isError: boolean | null;
  costUsd: number | null;
  usage: unknown;
};

export function summarize(events: ClaudeEvent[]): RunSummary {
  const init = events.find((e) => e.type === "system" && e.subtype === "init");
  const result = events.findLast((e) => e.type === "result");
  const sessionId =
    (typeof result?.session_id === "string" && result.session_id) ||
    (typeof init?.session_id === "string" && init.session_id) ||
    null;
  return {
    sessionId,
    resultText: typeof result?.result === "string" ? result.result : null,
    isError: typeof result?.is_error === "boolean" ? result.is_error : null,
    costUsd: typeof result?.total_cost_usd === "number" ? result.total_cost_usd : null,
    usage: result?.usage ?? null,
  };
}
