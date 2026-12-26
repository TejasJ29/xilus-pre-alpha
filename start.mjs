// Starts Xilus: npm start. The first start also installs the packages and makes a small test project.
// `npm start -- tessera` opens the other page, `npm start -- no-open` only prints the links.
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import console from "node:console";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const wanted = process.argv.slice(2);

function stop(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

function run(program, args, options = {}) {
  return spawnSync(program, args, { cwd: root, stdio: "inherit", ...options });
}

// npm tells where its own file is. Starting that with Node works on every system without a shell.
function npm(args, problem, options = {}) {
  const cli = process.env.npm_execpath;
  if (!cli) stop("Start the app with: npm start");
  const result = run(process.execPath, [cli, ...args], { encoding: "utf8", ...options });
  if (result.status !== 0) stop(`${result.stdout ?? ""}${result.stderr ?? ""}\n${problem}`);
}

function git(folder, args) {
  const result = run("git", args, { cwd: folder, stdio: ["ignore", "ignore", "inherit"] });
  if (result.status !== 0) stop("The test project could not be made. The lines above say why.");
}

// The app looks for a project to work on, with a git history and a "check" script.
function makeTestProject(folder) {
  console.log("Making a small test project in sandbox/hello-repo...");
  mkdirSync(folder, { recursive: true });
  cpSync(join(root, "starter-project"), folder, { recursive: true });
  git(folder, ["init", "--quiet", "--initial-branch=main"]);
  git(folder, ["add", "--all"]);
  const me = ["-c", "user.name=Xilus", "-c", "user.email=xilus@localhost", "-c", "commit.gpgsign=false"];
  git(folder, [...me, "commit", "--quiet", "--message=Start"]);
}

function openInBrowser(link) {
  const [program, args] =
    process.platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", link]]
      : [process.platform === "darwin" ? "open" : "xdg-open", [link]];
  const child = spawn(program, args, { stdio: "ignore", detached: true });
  child.on("error", () => console.log("Open one of the links above in your browser."));
  child.unref();
}

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  stop(
    `Xilus needs Node 22.18 or newer, and this is ${process.versions.node}. Get it from https://nodejs.org`,
  );
}
if (run("git", ["--version"], { stdio: "ignore" }).status !== 0) {
  stop("Xilus needs Git. Get it from https://git-scm.com, then open a new terminal.");
}

if (!existsSync(join(root, "node_modules", ".package-lock.json"))) {
  console.log("Installing the packages. Only the first start does this...");
  npm(["ci"], "The packages could not be installed. Check your internet connection and try again.");
}
const testProject = join(root, "sandbox", "hello-repo");
if (!process.env.ACR_PROJECT_DIR && !existsSync(join(testProject, ".git"))) makeTestProject(testProject);
console.log("Preparing the pages...");
npm(["run", "--silent", "build:web"], "The pages could not be built.", { stdio: "pipe" }); // quiet if it works

const app = spawn(process.execPath, [join("packages", "server", "src", "main.ts")], {
  cwd: root,
  stdio: ["inherit", "pipe", "inherit"],
});
// Ctrl+C reaches the app too. It stops its agents first, so wait for it.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    if (signal !== "SIGINT") app.kill(signal);
  });
}

const page = wanted.includes("tessera") ? "Tessera" : "Studio";
let seen = "";
let isOpened = wanted.includes("no-open");
app.stdout.on("data", (chunk) => {
  process.stdout.write(chunk);
  if (isOpened) return;
  seen += chunk.toString("utf8");
  const link = seen
    .split(/\r?\n/)
    .slice(0, -1)
    .find((line) => line.trim().startsWith(`${page} `));
  if (link === undefined) return;
  isOpened = true;
  openInBrowser(link.trim().slice(page.length).trim());
  console.log("\nXilus is running. Keep this window open, and press Ctrl+C to stop.\n");
});
app.on("exit", (code) => process.exit(code ?? 1));
