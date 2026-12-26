// Types for stable-database.mjs: only what TypeScript code (release.ts and the tests) uses.
import type { Lock, PendingDatabase } from "./stable-files.mjs";

export function takeDataLock(dataDir: string): Lock | null;
export function appliedMigrations(dataDir: string): string[];
export function hasDatabase(dataDir: string): boolean;
export function missingFrom(known: string[], applied: string[]): string[];
export function backupName(version: string): string;
export function backupFile(dataDir: string, version: string): string;
export function makeBackup(dataDir: string, version: string): Promise<void>;
export function removeOldBackups(dataDir: string, keep: number, known: string[][]): string[];
export function removeBackup(dataDir: string, version: string): void;
export function putBackupInPlace(pending: PendingDatabase): void;
