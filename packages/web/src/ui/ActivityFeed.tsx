// The live activity log: a filter box and one expandable row per event (newest first).
// Event text is untrusted: everything goes through safeText and is shown as React text.
import { memo, useId, useMemo, useRef, useState } from "react";
import { formatTime, type FeedEvent } from "../events.ts";
import type { Status } from "../useEventFeed.ts";
import { CopyButton } from "./CopyButton.tsx";
import { Expandable } from "./Expandable.tsx";
import { clipboardJson, eventTone, livePill, matchesFilter, prettyJson, safeText } from "./helpers.ts";
import { Chevron, Pill } from "./Pill.tsx";
import { enter, focusRing, panel } from "./styles.ts";

// Rows touch each other, so their focus ring is drawn inside the row instead of 2 px outside it.
const rowFocusRing = "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-400";

const dash = <span className="text-zinc-500">-</span>;

// memo: rows only re-render when their own event changes, not on every keystroke in the filter.
const EventRow = memo(function EventRow({ event, fresh }: { event: FeedEvent; fresh: boolean }) {
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false); // build the JSON only once the row has been opened
  const panelId = useId();

  return (
    <li className={`${enter} ${fresh ? "motion-safe:animate-flash" : ""}`}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          setOpen((o) => !o);
          setOpened(true);
        }}
        className={`grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-2.5 text-left text-sm transition-colors duration-150 ease-out-soft hover:bg-white/[0.03] md:grid-cols-[5.5rem_8rem_7rem_11rem_minmax(0,1fr)_auto] ${rowFocusRing}`}
      >
        <span className="text-xs text-zinc-500 tabular-nums">
          {safeText(formatTime(event.timestamp), 40)}
        </span>
        <span className="hidden truncate text-zinc-300 md:block">
          {event.agentId === null ? dash : safeText(event.agentId, 60)}
        </span>
        <span className="hidden truncate font-mono text-xs text-zinc-400 md:block">
          {event.taskId === null ? dash : safeText(event.taskId, 60)}
        </span>
        <span className="min-w-0">
          <Pill tone={eventTone(event.type, event.payload)} mono truncate>
            {safeText(event.type, 40)}
          </Pill>
        </span>
        <span className="order-last col-span-full truncate text-zinc-400 md:order-none md:col-span-1">
          {event.summary /* made safe and short once, when the event arrived */}
        </span>
        <Chevron open={open} />
      </button>
      <Expandable open={open} id={panelId}>
        {opened && (
          <div className="space-y-2 px-4 pt-1 pb-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500">
              <span>
                Event <span className="tabular-nums">#{event.id}</span>
                {event.agentId !== null && <> · {safeText(event.agentId, 60)}</>}
                {event.taskId !== null && <> · {safeText(event.taskId, 60)}</>}
              </span>
              <CopyButton text={() => clipboardJson(event.payload)} label="Copy JSON" />
            </div>
            <pre className="max-h-80 overflow-auto rounded-lg border border-white/[0.06] bg-zinc-950/60 p-3 font-mono text-xs leading-relaxed text-zinc-300">
              {prettyJson(event.payload)}
            </pre>
          </div>
        )}
      </Expandable>
    </li>
  );
});

type Props = { events: FeedEvent[]; hasToken: boolean; status: Status };

export function ActivityFeed({ events, hasToken, status }: Props) {
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  // Only events that arrive after the first catch-up are highlighted. The first time the feed is
  // connected, everything stored so far has been loaded; remember the newest id at that moment.
  const [baseline, setBaseline] = useState<number | null>(null);
  if (baseline === null && hasToken && status === "connected") setBaseline(events[0]?.id ?? 0);

  const shown = useMemo(() => events.filter((e) => matchesFilter(e, query)), [events, query]);
  const filtering = query.trim() !== "";
  const live = livePill(hasToken, status);

  function clear() {
    setQuery("");
    inputRef.current?.focus();
  }

  return (
    <section aria-labelledby="activity-heading" className={panel}>
      <header className="flex flex-wrap items-center gap-3 border-b border-white/[0.06] px-4 py-3">
        <h2 id="activity-heading" className="text-base font-semibold text-zinc-100">
          Activity
        </h2>
        <Pill tone={live.tone} dot pulse={live.pulse}>
          {live.label}
        </Pill>
        <span className="text-sm text-zinc-400 tabular-nums">
          {filtering ? `${shown.length} of ${events.length}` : events.length}{" "}
          {events.length === 1 ? "event" : "events"}
        </span>
        <div className="relative ml-auto w-full sm:w-72">
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && query !== "") {
                e.preventDefault();
                setQuery("");
              }
            }}
            placeholder="Filter by type, agent or task"
            aria-label="Filter by type, agent or task"
            spellCheck={false}
            className={`w-full rounded-lg border border-white/[0.08] bg-zinc-950/60 py-1.5 pr-8 pl-3 text-sm text-zinc-100 transition-colors duration-150 ease-out-soft placeholder:text-zinc-500 hover:border-white/[0.14] focus:border-sky-500/50 ${focusRing}`}
          />
          {query !== "" && (
            <button
              type="button"
              onClick={clear}
              aria-label="Clear filter"
              className={`absolute top-1/2 right-1.5 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-zinc-400 transition-colors duration-150 ease-out-soft hover:bg-white/[0.06] hover:text-zinc-100 ${focusRing}`}
            >
              <span aria-hidden="true">×</span>
            </button>
          )}
        </div>
      </header>

      {events.length === 0 ? (
        <p className="px-4 py-12 text-center text-sm text-zinc-500">
          No activity yet. Start by describing a goal above.
        </p>
      ) : shown.length === 0 ? (
        <p className="px-4 py-12 text-center text-sm text-zinc-500">No events match</p>
      ) : (
        <ul className="divide-y divide-white/[0.06]">
          {shown.map((event) => (
            <EventRow key={event.id} event={event} fresh={baseline !== null && event.id > baseline} />
          ))}
        </ul>
      )}
    </section>
  );
}
