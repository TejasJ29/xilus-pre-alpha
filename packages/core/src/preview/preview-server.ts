// The little web server behind one preview. It gives out the files of one commit and nothing else.
//
// The page it shows was written by an agent, so it is untrusted code in the user's browser. What keeps it
// away from the app:
// - Its own address, http://<48 random letters and digits>.localhost:<random port>. Browsers send every name
//   under .localhost to this computer. Another origin means it cannot read the app's page; another host
//   also means that they share no cookies (cookies do not look at the port).
// - The name is the key: every request must carry it in its Host header. So no other website or program
//   can find the preview, and a name that is made to point here (DNS rebinding) is refused.
// - The headers below: no connection to anywhere else, and only the app may show it in a frame.
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { MAX_FILE_BYTES, readFileOf, type CommitFiles } from "./commit-files.ts";

const HOST = "127.0.0.1"; // never anything else
const MAX_READS = 4; // each file read is one git process
const MAX_WAITING = 200;
const MAX_URL = 2000;

// For the iframe and, in case the address is opened by itself, also in the header.
// allow-same-origin is safe only because the preview has another origin than the app.
export const SANDBOX = "allow-scripts allow-same-origin allow-forms";

// Inline code and styles are fine: there is nothing here to protect from the page itself.
// Known gap: a page can still use WebRTC, which no header stops in Chrome (tried 2026-12-24). It could send
// what it holds to the outside, which is only files of its own commit.
const csp = (appOrigins: string[]) =>
  [
    "default-src 'none'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "media-src 'self' data: blob:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "frame-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    `frame-ancestors 'self' ${appOrigins.join(" ")}`,
    `sandbox ${SANDBOX}`,
  ].join("; ");

const HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-DNS-Prefetch-Control": "off",
  "Permissions-Policy":
    "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), bluetooth=(), display-capture=(), clipboard-read=()",
};

export type PreviewSite = {
  projectDir: string;
  files: CommitFiles;
  entry: string; // the page to start with; one of `files`
  appOrigins: string[]; // who may show it in a frame
  hooksDir?: string;
  onRequest?: () => void;
};
export type PreviewServer = { url: string; port: number; stop: () => Promise<void> };

const urlOf = (path: string) => `/${path.split("/").map(encodeURIComponent).join("/")}`;

export type Found = { file: string } | { redirect: string } | null;

// Looks the name up in the commit's list. The disk is never asked, so no trick with ".." or Windows names
// can lead anywhere: a name that is not exactly on the list does not exist.
export function findFile(rawUrl: string, files: ReadonlyMap<string, unknown>, entry: string): Found {
  const at = rawUrl.search(/[?#]/);
  const rawPath = at === -1 ? rawUrl : rawUrl.slice(0, at);
  if (rawUrl.length > MAX_URL || !rawPath.startsWith("/")) return null;
  if (rawPath === "/") return { redirect: urlOf(entry) };
  let path: string;
  try {
    path = decodeURIComponent(rawPath.slice(1));
  } catch {
    return null;
  }
  // The page may be written as if its own folder were the top: "/style.css" for public/style.css.
  const folder = entry.slice(0, entry.lastIndexOf("/") + 1);
  for (const name of [path, folder + path]) {
    if (files.has(name)) return { file: name };
    if (name.endsWith("/") && files.has(`${name}index.html`)) return { file: `${name}index.html` };
    if (files.has(`${name}/index.html`)) return { redirect: urlOf(`${name}/`) };
  }
  return null;
}

export async function startPreviewServer(site: PreviewSite): Promise<PreviewServer> {
  const { projectDir, files, entry, hooksDir } = site;
  const name = `${randomBytes(24).toString("hex")}.localhost`;
  const headers = { ...HEADERS, "Content-Security-Policy": csp(site.appOrigins) };
  const closing = new AbortController();
  let host = ""; // known once the port is
  let reading = 0;
  const waiting: (() => void)[] = [];

  function say(res: ServerResponse, status: number, text: string, extra: Record<string, string> = {}) {
    // A refused caller, or one that sent more than it should, gets no second request on this line.
    const close = status === 403 || status === 405 ? { Connection: "close" } : {};
    res.writeHead(status, { ...headers, "Content-Type": "text/plain; charset=utf-8", ...close, ...extra });
    res.end(res.req.method === "HEAD" ? undefined : text);
  }

  // A page asks for many files at once; only a few gits run at a time.
  async function read(path: string): Promise<Buffer> {
    if (reading >= MAX_READS) await new Promise<void>((go) => waiting.push(go));
    else reading++;
    try {
      return await readFileOf(projectDir, files.get(path)!, { hooksDir, signal: closing.signal });
    } finally {
      const next = waiting.shift();
      if (next) next();
      else reading--;
    }
  }

  async function answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.headers.host?.toLowerCase() !== host) return say(res, 403, "forbidden");
    if (req.method !== "GET" && req.method !== "HEAD") {
      return say(res, 405, "only reading is possible here", { Allow: "GET, HEAD" });
    }
    // A service worker would stay in the browser and could show an old page.
    if (req.headers["service-worker"] !== undefined) return say(res, 403, "forbidden");
    site.onRequest?.();
    const found = findFile(req.url ?? "", files, entry);
    if (found === null) return say(res, 404, "This page or file does not exist.");
    if ("redirect" in found) return say(res, 302, "", { Location: found.redirect });
    const { size, contentType } = files.get(found.file)!;
    if (size > MAX_FILE_BYTES) return say(res, 413, "This file is too large for the preview.");
    const head = { ...headers, "Content-Type": contentType, "Content-Length": String(size) };
    if (req.method === "HEAD") {
      res.writeHead(200, head).end();
      return;
    }
    if (waiting.length >= MAX_WAITING) return say(res, 503, "too many requests at once");
    const body = await read(found.file);
    res.writeHead(200, { ...head, "Content-Length": String(body.length) }).end(body);
  }

  const server = createServer(
    { requestTimeout: 10_000, headersTimeout: 10_000, keepAliveTimeout: 5_000, maxHeaderSize: 16 * 1024 },
    (req, res) => {
      answer(req, res).catch(() => {
        // Never git's own words: they hold the folder's path.
        if (res.headersSent) res.destroy();
        else say(res, 500, "This file could not be read.");
      });
    },
  );
  server.maxConnections = 50;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, HOST, resolve);
  });
  server.on("error", () => {}); // one bad connection must never end the app
  const { port } = server.address() as { port: number };
  host = `${name}:${port}`;

  function stop(): Promise<void> {
    closing.abort();
    return new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
  return { url: `http://${host}${urlOf(entry)}`, port, stop };
}
