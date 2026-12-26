// Waiting rules for reconnecting the live stream. Pure, so they can be tested without a server.
export const FIRST_DELAY_MS = 1000;
export const MAX_DELAY_MS = 10_000;
// A stream that stayed up this long counts as healthy: the next drop starts from a short wait again.
// Resetting sooner would let a server that accepts and then drops at once be hammered every second.
export const STABLE_MS = 30_000;

// The base wait after a drop: back to the first delay only if the stream had been up long enough.
export function delayAfterDrop(currentDelay: number, upForMs: number | null): number {
  return upForMs !== null && upForMs >= STABLE_MS ? FIRST_DELAY_MS : currentDelay;
}

export function nextDelay(delay: number): number {
  return Math.min(delay * 2, MAX_DELAY_MS);
}

// ±20 %, so retries never fall into lockstep (say, two tabs after a server restart). `random` is for tests.
export function withJitter(delay: number, random: () => number = Math.random): number {
  return Math.round(delay * (0.8 + 0.4 * random()));
}
