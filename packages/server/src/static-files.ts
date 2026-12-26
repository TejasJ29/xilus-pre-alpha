// Static page files. The set of servable files is decided once at startup, so a request
// can only ever reach a file that was on the list: request input never touches the disk path.
import { existsSync, readdirSync } from "node:fs";
import { extname, join, relative } from "node:path";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
};

export type StaticFile = { path: string; contentType: string };

// Keys look like "/assets/app.js". A Map (not an object) so "__proto__" is just a missing key.
export type StaticFiles = Map<string, StaticFile>;

export function buildStaticFiles(webDir: string): StaticFiles | null {
  const files: StaticFiles = new Map();
  // webDir comes from our own code, not from a request.
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- webDir is set by our own code
  if (!existsSync(webDir)) return null;
  // withFileTypes: symlinks are not isFile(), so they are never served.
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- webDir is set by our own code
  for (const entry of readdirSync(webDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const contentType = CONTENT_TYPES[extname(entry.name).toLowerCase()];
    if (contentType === undefined) continue; // unknown extensions are not served
    const absolute = join(entry.parentPath, entry.name);
    const url = "/" + relative(webDir, absolute).split("\\").join("/");
    files.set(url, { path: absolute, contentType });
  }
  return files;
}
