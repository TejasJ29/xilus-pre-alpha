// A small "Copy" button. The label turns into "Copied" (or "Copy failed") for 1.5 seconds.
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { focusRing, pressable } from "./styles.ts";

type CopyState = "idle" | "copied" | "failed";

function stateClasses(state: CopyState): string {
  if (state === "copied") return "bg-emerald-500/15 text-emerald-400 ring-emerald-500/25";
  if (state === "failed") return "bg-rose-500/15 text-rose-400 ring-rose-500/25";
  return "bg-zinc-800 text-zinc-300 ring-white/10 hover:bg-zinc-700 hover:text-zinc-100";
}

// `text` is a function so big JSON is only built when the user actually clicks.
export function CopyButton({ text, label = "Copy" }: { text: () => string; label?: string }) {
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy(e: MouseEvent) {
    // The button often sits inside a clickable card or row; copying should not also toggle it.
    e.stopPropagation();
    let next: CopyState = "copied";
    try {
      await navigator.clipboard.writeText(text());
    } catch {
      next = "failed"; // no clipboard access (permission denied or not a secure page)
    }
    setState(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 1500);
  }

  const shown = state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : label;
  return (
    <>
      <button
        type="button"
        onClick={(e) => void copy(e)}
        className={`shrink-0 rounded-md px-2 py-1 text-xs font-medium ring-1 ring-inset ${stateClasses(state)} ${pressable} ${focusRing}`}
      >
        {shown}
      </button>
      <span className="sr-only" aria-live="polite">
        {state === "idle" ? "" : shown}
      </span>
    </>
  );
}
