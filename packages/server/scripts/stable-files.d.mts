// Types for stable-files.mjs: only what TypeScript code (release.ts and the tests) uses.
export type Paths = {
  root: string;
  release: string;
  versions: string;
  locks: string;
  tools: string;
  switchFile: string;
};
export type PendingDatabase = { dataDir: string; backup: string; aside: string };
export type SwitchState = {
  format: 1;
  kind: "release" | "rollback";
  current: string;
  previous: string | null;
  last: number;
  confirmed: boolean;
  leftBehind: string[];
  dataDir: string;
  database: PendingDatabase | null;
};
export type VersionInfo = {
  format: 1;
  name: string;
  commit: string;
  madeAt: string;
  migrations: string[];
  bytes: number;
  filesHash: string;
};
export type Lock = { release: () => void };

export class StableError extends Error {}
export const TOOL_FILES: string[];
export const SCRIPTS_DIR: string;
export const MAIN_FILE: string;
export const VERSION_FILE: string;
export function messageOf(err: unknown): string;
export function pathsOf(root: string): Paths;
export function numberOf(name: string): number;
export function versionDir(paths: Paths, name: string): string;
export function makeReleaseDirs(paths: Paths): void;
export function removeInside(parent: string, name: string): void;
export function removeVersion(paths: Paths, name: string): void;
export function takeReleaseLock(paths: Paths): Lock | null;
export function takeVersionLock(paths: Paths, name: string, shared: boolean): Lock | null;
export function readSwitch(
  paths: Paths,
): { ok: true; state: SwitchState } | { ok: false; missing: boolean; reason: string; state?: undefined };
export function writeSwitch(paths: Paths, state: SwitchState): void;
export function listVersionDirs(paths: Paths): string[];
export function listVersions(paths: Paths): string[];
export function readVersion(
  paths: Paths,
  name: string,
): { ok: true; info: VersionInfo } | { ok: false; reason: string };
export function finishVersion(
  paths: Paths,
  name: string,
  facts: { commit: string; migrations: string[] },
): void;
export function versionProblem(paths: Paths, name: string): string | null;
export function installTools(paths: Paths, name: string): void;
export function removeOldTools(paths: Paths, name: string): void;
export function dataDirOf(root: string, usual?: string): string;
export function samePath(a: string, b: string): boolean;
