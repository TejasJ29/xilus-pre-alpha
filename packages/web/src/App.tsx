// Everything is rendered as React text (React escapes it); nothing is inserted as HTML.
import PromptPanel from "./PromptPanel.tsx";
import { useEventFeed } from "./useEventFeed.ts";
import { ActivityFeed } from "./ui/ActivityFeed.tsx";
import { connectionPill } from "./ui/helpers.ts";
import { Pill } from "./ui/Pill.tsx";

export default function App({ token }: { token: string | null }) {
  const { events, status } = useEventFeed(token);
  const hasToken = token !== null;
  const connection = connectionPill(hasToken, status);

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <header className="sticky top-0 z-10 border-b border-white/[0.08] bg-zinc-950/80 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3">
          <div className="flex items-center gap-3">
            <span
              aria-hidden="true"
              className="size-7 shrink-0 rounded-lg bg-linear-to-br from-sky-300 to-sky-600 ring-1 ring-white/20 ring-inset"
            />
            <div>
              <h1 className="text-sm leading-tight font-semibold">Control room</h1>
              <p className="text-xs text-zinc-500">local · 127.0.0.1</p>
            </div>
          </div>
          <Pill tone={connection.tone} dot pulse={connection.pulse}>
            {connection.label}
          </Pill>
        </div>
      </header>
      <main className="mx-auto max-w-6xl space-y-6 px-4 py-6">
        <PromptPanel token={token} />
        <ActivityFeed events={events} hasToken={hasToken} status={status} />
      </main>
    </div>
  );
}
