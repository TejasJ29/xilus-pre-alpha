// One of the parts beside the work: in the row with a line to drag, or floating over the page as a window.
// Where it is in the page never changes, only its place on the screen, so a preview keeps running.
import { useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { moveFloat, sizeFloat, type Rect, type Room } from "../lib/layout.ts";
import { Button } from "./controls.tsx";

const STEP = 16;
const BIG_STEP = 64;

const ARROWS = new Map([
  ["ArrowLeft", [-1, 0]],
  ["ArrowRight", [1, 0]],
  ["ArrowUp", [0, -1]],
  ["ArrowDown", [0, 1]],
]);

// Follows one pointer from press to release and says how far it moved since the last time.
function useDrag(onMove: (x: number, y: number) => void) {
  const last = useRef<{ x: number; y: number } | null>(null);
  const end = () => {
    last.current = null;
    document.documentElement.classList.remove("is-dragging");
  };
  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (event.button !== 0 || (event.target as Element).closest("button, a")) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      last.current = { x: event.clientX, y: event.clientY };
      document.documentElement.classList.add("is-dragging");
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      if (last.current === null) return;
      onMove(event.clientX - last.current.x, event.clientY - last.current.y);
      last.current = { x: event.clientX, y: event.clientY };
    },
    onPointerUp: end,
    onPointerCancel: end,
    onLostPointerCapture: end,
  };
}

type DividerProps = {
  label: string;
  range: { min: number; max: number; now: number };
  isMirrored?: boolean; // the part it sizes is at its right
  onMove: (by: number) => void;
  onReset: () => void;
};

export function Divider({ label, range, isMirrored, onMove, onReset }: DividerProps) {
  const drag = useDrag((x) => onMove(x));
  function onKeyDown(event: KeyboardEvent) {
    const [x = 0] = ARROWS.get(event.key) ?? [];
    const toEnd = event.key === "Home" ? range.min : event.key === "End" ? range.max : null;
    if (x === 0 && toEnd === null) return;
    event.preventDefault();
    const by =
      toEnd === null ? x * (event.shiftKey ? BIG_STEP : STEP) : (toEnd - range.now) * (isMirrored ? -1 : 1);
    onMove(by);
  }
  return (
    <div
      {...drag}
      className="divider"
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={Math.round(range.min)}
      aria-valuemax={Math.round(range.max)}
      aria-valuenow={Math.round(range.now)}
      title="Drag, or use the arrow keys. Double-click for the first size."
      onKeyDown={onKeyDown}
      onDoubleClick={onReset}
    />
  );
}

type PaneProps = {
  name: string; // "Chat"
  className: string;
  width: number | null; // null: it fills its place (small screens)
  rect: Rect | null; // null: in the row
  isOnTop?: boolean;
  tools?: ReactNode;
  children: ReactNode;
  room: Room;
  canFloat: boolean;
  onRect: (rect: Rect) => void;
  onFloat: () => void;
  onDock: () => void;
  onTouch?: () => void;
};

export function Pane(props: PaneProps) {
  const { name, rect, room, onRect } = props;
  const isFloating = rect !== null;
  const move = useDrag((x, y) => rect && onRect(moveFloat(rect, x, y, room)));
  const size = useDrag((x, y) => rect && onRect(sizeFloat(rect, x, y, room)));
  function onKeyDown(event: KeyboardEvent) {
    const [x = 0, y = 0] = ARROWS.get(event.key) ?? [];
    if (rect === null || (x === 0 && y === 0)) return;
    event.preventDefault();
    onRect((event.shiftKey ? sizeFloat : moveFloat)(rect, x * STEP, y * STEP, room));
  }
  return (
    <section
      className={`pane ${props.className}${isFloating ? " pane-floating" : ""}${props.isOnTop ? " pane-top" : ""}`}
      aria-label={name}
      style={rect ?? (props.width === null ? undefined : { width: props.width })}
      onPointerDownCapture={props.onTouch}
      onFocusCapture={props.onTouch}
    >
      <header className="pane-head" {...(isFloating ? move : {})}>
        <h2 className="pane-name">{name}</h2>
        {isFloating ? (
          <button
            type="button"
            className="pane-grip"
            aria-label={`Move ${name} with the arrow keys. Hold Shift to change its size.`}
            onKeyDown={onKeyDown}
          >
            Arrow keys move it, with Shift they size it
          </button>
        ) : null}
        <div className="pane-tools">
          {props.tools}
          {props.canFloat ? (
            <Button
              look="quiet"
              icon={isFloating ? "dock" : "float"}
              isIconOnly
              aria-label={isFloating ? `Put ${name} back in the row` : `Let ${name} float`}
              title={isFloating ? "Put it back in the row" : "Let it float"}
              onClick={isFloating ? props.onDock : props.onFloat}
            />
          ) : null}
        </div>
      </header>
      <div className="pane-body">{props.children}</div>
      {isFloating ? <div className="pane-corner" aria-hidden="true" {...size} /> : null}
    </section>
  );
}
