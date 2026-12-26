// A figure of the crew. Still ones are a few SVG shapes; one that comes together is drawn on a canvas.
import { useEffect, useMemo, useRef } from "react";
import { COLS, ROWS, tileAt, tilesOf, type SpriteName } from "../lib/sprites.ts";
import { useCalm } from "./calm.ts";

export type FigureLook = "lit" | "dim" | "gone";
const KINDS = ["b", "s", "v", "l", "d"];

type FigureProps = { name: SpriteName; size: number; look?: FigureLook; isWorking?: boolean };

// `size`: the width of one tile in pixels. Always decoration: the words beside it say the same.
export function Figure({ name, size, look = "lit", isWorking = false }: FigureProps) {
  const shapes = useMemo(() => {
    const tiles = tilesOf(name);
    return KINDS.map((kind) => ({
      kind,
      path: tiles
        .filter((tile) => tile.kind === kind)
        .map(({ x, y }) => `M${x} ${y}h1v1h-1z`)
        .join(""),
    })).filter(({ path }) => path !== "");
  }, [name]);
  return (
    <svg
      className={`figure figure-${look}${isWorking ? " is-working" : ""}`}
      width={COLS * size}
      height={ROWS * size}
      viewBox={`0 0 ${COLS} ${ROWS}`}
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      {shapes.map(({ kind, path }) => (
        <path key={kind} className={`tile-${kind}`} d={path} />
      ))}
    </svg>
  );
}

const PALETTE = {
  lit: { b: "#e9e2f8", s: "#9d90b8", v: "#8353f7", l: "#c9b5ff", d: "#1a1128" },
  dim: { b: "#5a4d75", s: "#3a3050", v: "#46366b", l: "#6c5c8c", d: "#0d0913" },
} as const;
const MARGIN = 6; // tiles of room around the figure for the ones that are still flying
const ASSEMBLE_MS = 1100;

type AssemblingProps = { name: SpriteName; size: number; look: FigureLook | "looking"; onDone?: () => void };

// Looking: its tiles drift. Found: they fall into place. Gone: only the seams between the tiles are left.
export function AssemblingFigure({ name, size, look, onDone }: AssemblingProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const isCalm = useCalm();
  const wasLooking = useRef(true);
  const doneRef = useRef(onDone);
  useEffect(() => {
    doneRef.current = onDone;
  }, [onDone]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const ratio = Math.max(1, Math.round(window.devicePixelRatio || 1));
    canvas.width = (COLS + 2 * MARGIN) * size * ratio;
    canvas.height = (ROWS + MARGIN) * size * ratio;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const tiles = tilesOf(name);
    const colours = look === "dim" ? PALETTE.dim : PALETTE.lit;
    const square = (x: number, y: number, side = size) =>
      context.fillRect((x + MARGIN) * size, (y + MARGIN) * size, side, side);
    const clear = () => context.clearRect(0, 0, canvas.width, canvas.height);

    function drawSeams() {
      clear();
      context!.fillStyle = "#4b3f63";
      const dot = Math.max(2, Math.round(size / 4));
      for (const { x, y } of tiles) square(x, y, dot);
    }
    function drawFigure(progress: number) {
      clear();
      for (const tile of tiles) {
        const { x, y, alpha } = tileAt(tile, progress);
        context!.globalAlpha = alpha;
        context!.fillStyle = colours[tile.kind as keyof typeof colours];
        square(x, y);
      }
      context!.globalAlpha = 1;
    }
    function drawLooking(seconds: number) {
      clear();
      context!.fillStyle = "#8353f7";
      const wave = isCalm ? 0 : seconds * 9;
      for (const { x, y } of tiles) {
        const near = Math.cos((x + y - wave) * 0.42);
        context!.globalAlpha = isCalm ? 0.35 : 0.14 + 0.5 * Math.max(0, near);
        square(x, y, Math.round(size * 0.6));
      }
      context!.globalAlpha = 1;
    }

    let frame = 0;
    const startedAt = performance.now();
    if (look === "looking") {
      wasLooking.current = true;
      const loop = (now: number) => {
        drawLooking((now - startedAt) / 1000);
        if (!isCalm) frame = requestAnimationFrame(loop);
      };
      loop(startedAt);
    } else if (look === "gone") {
      wasLooking.current = false;
      drawSeams();
      doneRef.current?.();
    } else {
      const isArriving = wasLooking.current && !isCalm;
      wasLooking.current = false;
      const step = (now: number) => {
        const progress = isArriving ? Math.min(1, (now - startedAt) / ASSEMBLE_MS) : 1;
        drawFigure(progress);
        if (progress < 1) frame = requestAnimationFrame(step);
        else doneRef.current?.();
      };
      step(startedAt);
    }
    return () => cancelAnimationFrame(frame);
  }, [name, size, look, isCalm]);

  return (
    <span className="assembling" style={{ width: COLS * size, height: ROWS * size }} aria-hidden="true">
      <canvas
        ref={canvasRef}
        style={{
          width: (COLS + 2 * MARGIN) * size,
          height: (ROWS + MARGIN) * size,
          left: -MARGIN * size,
          top: -MARGIN * size,
        }}
      />
    </span>
  );
}
