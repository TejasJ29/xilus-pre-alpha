// A region that opens and closes smoothly. Animating grid rows from 0fr to 1fr lets the browser
// work out the real height, so no measuring code is needed.
import type { ReactNode } from "react";

export function Expandable({ open, id, children }: { open: boolean; id: string; children: ReactNode }) {
  return (
    <div
      id={id}
      // Closed content stays in the page for the animation, so `inert` keeps it out of tab order and screen readers.
      inert={!open}
      className={`grid transition-[grid-template-rows] duration-220 ease-out-soft motion-reduce:transition-none ${open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}
    >
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}
