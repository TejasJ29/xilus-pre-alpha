// Smoke test: starts the real app on a free port and checks that it answers.
// Run with: node packages/server/scripts/smoke-test.ts
// Only GET requests are sent. A POST would start a real AI run.
import { spawn, type ChildProcessByStdio } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";

export type SmokeResult = { ok: boolean; reason: string };

const MAIN_FILE = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const START_TIMEOUT_MS = 20_000;
const STOP_TIMEOUT_MS = 5_000;
const REQUEST_TIMEOUT_MS = 5_000;
const STDERR_KEEP_CHARS = 4_000; // kept while running; only the last 2000 are reported
const STDERR_REPORT_CHARS = 2_000;
// The start line is "http://127.0.0.1:PORT/#token=TOKEN" and ends with a newline.
const TOKEN_LINE = /\/#token=([A-Za-z0-9_-]+)\r?\n/;

type ServerState = {
  exited: boolean;
  exitText: string;
  stderr: string;
  token: string;
};

type RunningServer = {
  child: ChildProcessByStdio<null, Readable, Readable>;
  state: ServerState;
  tokenFound: Promise<string>;
  exited: Promise<void>;
};

// Asks the OS for an unused port, then releases it for the server to take.
function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => {
        if (address !== null && typeof address === "object") resolvePort(address.port);
        else reject(new Error("could not read a free port"));
      });
    });
  });
}

function startServer(port: number, projectDir: string, dataDir: string): RunningServer {
  // shell: false and an argument array, so nothing is parsed by a shell.
  // The project and data folders are always ours, so the user's real database is never touched.
  const child = spawn(process.execPath, [MAIN_FILE], {
    shell: false,
    env: { ...process.env, ACR_PORT: String(port), ACR_PROJECT_DIR: projectDir, ACR_DATA_DIR: dataDir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const state: ServerState = { exited: false, exitText: "", stderr: "", token: "" };

  let resolveToken: (token: string) => void = () => undefined;
  const tokenFound = new Promise<string>((resolveFound) => (resolveToken = resolveFound));

  let stdout = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    if (state.token !== "") return; // keep draining the pipe, but stop collecting
    stdout += chunk;
    const match = TOKEN_LINE.exec(stdout);
    if (match?.[1] !== undefined) {
      state.token = match[1];
      resolveToken(state.token);
    }
  });

  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    state.stderr = (state.stderr + chunk).slice(-STDERR_KEEP_CHARS);
  });

  const exited = new Promise<void>((resolveExit) => {
    const finish = () => {
      state.exited = true;
      resolveExit();
    };
    child.once("exit", (code, signal) => {
      state.exitText = signal !== null ? `signal ${signal}` : `code ${code}`;
      finish();
    });
    child.once("error", (err) => {
      state.stderr += err.message;
      state.exitText = "failed to start";
      finish();
    });
  });

  return { child, state, tokenFound, exited };
}

// Waits for the start line, with a time limit, or for the server to die first.
async function waitForToken(server: RunningServer): Promise<string> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`no start line within ${START_TIMEOUT_MS / 1000} seconds`)),
      START_TIMEOUT_MS,
    );
  });
  const died = server.exited.then(() => {
    throw new Error("the server exited before it printed its start line");
  });
  try {
    return await Promise.race([server.tokenFound, timeout, died]);
  } finally {
    clearTimeout(timer);
  }
}

// One list route: 200 with a JSON array with the token, 401 without it. Null when that is so.
async function listProblem(port: number, path: string, token: string): Promise<string | null> {
  const url = `http://127.0.0.1:${port}${path}`;
  const signal = () => AbortSignal.timeout(REQUEST_TIMEOUT_MS);

  const withToken = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: signal(),
  });
  const body = await withToken.text();
  if (withToken.status !== 200)
    return `GET ${path} with the token returned ${withToken.status}, expected 200.`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return `GET ${path} with the token did not return JSON.`;
  }
  if (!Array.isArray(parsed)) return `GET ${path} with the token did not return a JSON array.`;

  const withoutToken = await fetch(url, { signal: signal() });
  await withoutToken.text();
  return withoutToken.status === 401
    ? null
    : `GET ${path} without a token returned ${withoutToken.status}, expected 401.`;
}

async function checkApi(port: number, token: string): Promise<SmokeResult> {
  for (const path of ["/api/plans", "/api/agents"]) {
    const problem = await listProblem(port, path, token);
    if (problem !== null) return { ok: false, reason: problem };
  }
  const reason =
    "started, GET /api/plans and /api/agents gave 200 with a JSON array, and 401 without a token";
  return { ok: true, reason };
}

// Stops the server: a polite kill first, then SIGKILL if it has not exited in time.
async function stopServer(server: RunningServer): Promise<void> {
  if (server.state.exited) return;
  server.child.kill();
  let timer: NodeJS.Timeout | undefined;
  const stopped = new Promise<boolean>((resolveStopped) => {
    timer = setTimeout(() => resolveStopped(false), STOP_TIMEOUT_MS);
  });
  const exitedInTime = await Promise.race([server.exited.then(() => true), stopped]);
  clearTimeout(timer);
  if (!exitedInTime) {
    server.child.kill("SIGKILL");
    await server.exited;
  }
}

// The token must never reach the output, so it is removed from stderr before reporting.
function stderrTail(state: ServerState): string {
  const text = state.token !== "" ? state.stderr.split(state.token).join("[token removed]") : state.stderr;
  return text.slice(-STDERR_REPORT_CHARS);
}

function describeFailure(err: unknown, server: RunningServer | undefined): string {
  if (server?.state.exited === true) {
    return `the server exited early (${server.state.exitText}). Last stderr:\n${stderrTail(server.state)}`;
  }
  return err instanceof Error ? err.message : String(err);
}

// A failed removal is only a warning: it must not change the test result.
function removeTempDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Warning: could not remove ${dir}: ${message}`);
  }
}

// Never throws: every problem comes back as ok: false with a reason.
export async function runSmokeTest(): Promise<SmokeResult> {
  let server: RunningServer | undefined;
  let tempDir: string | undefined;
  try {
    tempDir = mkdtempSync(join(tmpdir(), "acr-smoke-"));
    const port = await freePort();
    server = startServer(port, tempDir, join(tempDir, "data"));
    const token = await waitForToken(server);
    return await checkApi(port, token);
  } catch (err) {
    return { ok: false, reason: describeFailure(err, server) };
  } finally {
    // The server must be gone before its folder is removed.
    if (server !== undefined) await stopServer(server);
    if (tempDir !== undefined) removeTempDir(tempDir);
  }
}

// Only run when this file is the one Node was asked to run, not when a test imports it.
const isDirectRun =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isDirectRun) {
  const result = await runSmokeTest();
  if (result.ok) {
    console.log(`Smoke test passed: ${result.reason}.`);
  } else {
    console.error(`Smoke test failed: ${result.reason}`);
  }
  process.exitCode = result.ok ? 0 : 1;
}
