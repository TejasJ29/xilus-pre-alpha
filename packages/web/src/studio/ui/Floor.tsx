// Draws the floor (lib/floor.ts) under everything marked with data-post, and lights the ones that are ready.
import { useEffect, useRef, type RefObject } from "react";
import { floorTiles } from "../lib/floor.ts";
import { useCalm } from "./calm.ts";

const ROWS = 8;
const LIGHT_MS = 700;

// `lit`: the names (data-post) of those who can work.
export function Floor({
  stage,
  lit,
  size,
}: {
  stage: RefObject<HTMLElement | null>;
  lit: string;
  size: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const isCalm = useCalm();
  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext("2d");
    const root = stage.current;
    if (!canvas || !context || !root) return;
    const names = lit.split(" ").filter(Boolean);
    let frame = 0;

    function draw(power: number) {
      const { left, width } = canvas!.getBoundingClientRect();
      const ratio = Math.max(1, Math.round(window.devicePixelRatio || 1));
      canvas!.width = width * ratio;
      canvas!.height = ROWS * size * ratio;
      context!.setTransform(ratio, 0, 0, ratio, 0, 0);
      const lights = [...root!.querySelectorAll<HTMLElement>("[data-post]")]
        .filter((post) => names.includes(post.dataset.post ?? ""))
        .map((post) => {
          const box = post.getBoundingClientRect();
          return (box.left + box.width / 2 - left) / size;
        });
      for (const { x, y, colour } of floorTiles(Math.ceil(width / size), ROWS, lights, power)) {
        context!.fillStyle = colour;
        context!.fillRect(x * size, y * size, size - 1, size - 1);
      }
    }

    const startedAt = performance.now();
    let power = isCalm || names.length === 0 ? 1 : 0;
    const step = (now: number) => {
      power = isCalm ? 1 : Math.min(1, (now - startedAt) / LIGHT_MS);
      // A few big steps look like tiles going on; a smooth fade would not.
      draw(Math.ceil(power * 8) / 8);
      if (power < 1) frame = requestAnimationFrame(step);
    };
    step(startedAt);
    const observer = new ResizeObserver(() => draw(Math.max(power, 1 / 8)));
    observer.observe(canvas);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [stage, lit, size, isCalm]);
  return <canvas ref={ref} className="floor" style={{ height: ROWS * size }} aria-hidden="true" />;
}
