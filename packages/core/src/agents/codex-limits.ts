// What Codex says about the limits of the user's ChatGPT plan. It sends this by itself while it works; the app
// never asks for it. With an API key there are no such limits, and nothing comes.
import type { PlanLimit } from "../storage/tool-usage.ts";

type Json = Record<string, unknown>;
const objectOf = (value: unknown): Json =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {};

const NAME = /^[\w][\w .:+-]{0,39}$/;
const YEAR_MINUTES = 366 * 24 * 60;

function limitIn(value: unknown, key: string, name: string | null, now: Date): PlanLimit[] {
  const { usedPercent, windowDurationMins: length, resetsAt } = objectOf(value);
  if (typeof usedPercent !== "number" || !Number.isFinite(usedPercent) || usedPercent < 0) return [];
  const minutes = typeof length === "number" ? length : null;
  if (minutes !== null && (!Number.isInteger(minutes) || minutes < 1 || minutes > YEAR_MINUTES)) return [];
  const nowS = now.getTime() / 1000;
  const reset = typeof resetsAt === "number" && Number.isFinite(resetsAt) ? resetsAt : null;
  // An old number: that limit has begun anew since.
  if (reset !== null && reset <= nowS) return [];
  const isUsable = reset !== null && reset <= nowS + (YEAR_MINUTES + 60) * 60;
  const until = isUsable ? new Date(reset * 1000).toISOString() : null;
  return [{ key, minutes, name, percent: Math.min(100, usedPercent), resetsAt: until }];
}

// Empty for every other line. A part that is missing in one message says nothing about it.
export function readCodexLimits(line: Json, now = new Date()): PlanLimit[] {
  if (line.method !== "account/rateLimits/updated") return [];
  const { limitId, limitName, primary, secondary } = objectOf(objectOf(line.params).rateLimits);
  // A limit of its own, such as that of one model.
  const isOther = typeof limitId === "string" && limitId !== "codex";
  if (isOther && !NAME.test(limitId)) return [];
  const id = isOther ? limitId : "codex";
  const name = isOther && typeof limitName === "string" && NAME.test(limitName) ? limitName : null;
  return [
    ...limitIn(primary, `${id}/primary`, name, now),
    ...limitIn(secondary, `${id}/secondary`, name, now),
  ];
}
