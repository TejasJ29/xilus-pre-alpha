// Small visual pieces: status pill, spinner and chevron. Pure presentation, no state.
import type { ReactNode } from "react";
import type { Tone } from "./helpers.ts";

// One fixed class string per tone (a switch, so Tailwind sees every class written out in full).
function toneClasses(tone: Tone): string {
  switch (tone) {
    case "sky":
      return "bg-sky-500/15 text-sky-400 ring-sky-500/25";
    case "emerald":
      return "bg-emerald-500/15 text-emerald-400 ring-emerald-500/25";
    case "amber":
      return "bg-amber-500/15 text-amber-400 ring-amber-500/25";
    case "rose":
      return "bg-rose-500/15 text-rose-400 ring-rose-500/25";
    case "violet":
      return "bg-violet-500/15 text-violet-400 ring-violet-500/25";
    case "faint":
      return "bg-zinc-500/10 text-zinc-500 ring-zinc-500/15";
    default:
      return "bg-zinc-500/15 text-zinc-400 ring-zinc-500/25";
  }
}

type PillProps = {
  tone: Tone;
  children: ReactNode;
  dot?: boolean; // a small dot in front of the label
  pulse?: boolean; // the dot pulses (for "working" and "live" states)
  truncate?: boolean; // cut long labels with an ellipsis instead of wrapping
  mono?: boolean;
};

export function Pill({
  tone,
  children,
  dot = false,
  pulse = false,
  truncate = false,
  mono = false,
}: PillProps) {
  return (
    <span
      className={`inline-flex max-w-full items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${toneClasses(tone)} ${mono ? "font-mono" : ""}`}
    >
      {(dot || pulse) && (
        <span
          aria-hidden="true"
          className={`size-1.5 shrink-0 rounded-full bg-current ${pulse ? "motion-safe:animate-pulse" : ""}`}
        />
      )}
      <span className={truncate ? "truncate" : ""}>{children}</span>
    </span>
  );
}

// A border spinner for buttons. With reduced motion it stays still.
export function Spinner() {
  return (
    <span
      aria-hidden="true"
      className="size-4 shrink-0 rounded-full border-2 border-zinc-950/30 border-t-zinc-950 motion-safe:animate-spin"
    />
  );
}

// A chevron drawn with two borders: points down when closed, up when open.
export function Chevron({ open }: { open: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`mt-1 size-2 shrink-0 border-r-[1.5px] border-b-[1.5px] border-zinc-500 transition-[rotate] duration-220 ease-out-soft motion-reduce:transition-none ${open ? "rotate-225" : "rotate-45"}`}
    />
  );
}
