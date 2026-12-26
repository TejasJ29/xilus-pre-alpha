// Types for stable-back.mjs: only what the tests use.
import type { Paths, SwitchState } from "./stable-files.mjs";

export type BackPlan =
  { ok: false; reason: string } | { ok: true; from: string | null; to: string; next: SwitchState };
export function planBack(paths: Paths, dataDir?: string): BackPlan;
export function goBack(
  paths: Paths,
  plan: BackPlan,
  log: (line: string) => void,
  options?: { waitMs?: number; onStep?: (step: string) => void },
): Promise<void>;
