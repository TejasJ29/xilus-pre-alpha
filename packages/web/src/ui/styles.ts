// Shared class strings. Kept as whole literal strings so Tailwind can find them when it scans the code.

// The same visible keyboard focus ring on every interactive element.
export const focusRing =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400";

// Colour changes in 150 ms, and a slight press-in (100 ms) that is skipped when motion is reduced.
export const pressable =
  "transition-[color,background-color,border-color,box-shadow,scale] duration-150 ease-out-soft active:duration-100 motion-safe:enabled:active:scale-[0.98]";

// A panel on the page background.
export const panel = "rounded-xl border border-white/[0.08] bg-zinc-900/70";

// New items fade in and slide up 6 px; with reduced motion they only fade.
export const enter =
  "transition-[opacity,translate] duration-220 ease-out-soft starting:opacity-0 motion-safe:starting:translate-y-1.5";

// Small uppercase label above a group of details.
export const fieldLabel = "text-xs font-medium tracking-wide text-zinc-500 uppercase";
