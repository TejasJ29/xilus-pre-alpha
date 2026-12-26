// The project's check: every JavaScript file must be free of syntax errors. Needs only Node.
const { spawnSync } = require("node:child_process");
const { readdirSync } = require("node:fs");
const { join } = require("node:path");

const files = readdirSync(__dirname, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.(js|mjs|cjs)$/.test(entry.name))
  .map((entry) => join(entry.parentPath, entry.name))
  .filter((file) => !/[\\/](node_modules|\.git)[\\/]/.test(file));

const broken = files.filter(
  (file) => spawnSync(process.execPath, ["--check", file], { stdio: "inherit" }).status !== 0,
);
console.log(`Checked ${files.length} file(s), ${broken.length} with errors.`);
process.exit(broken.length === 0 ? 0 : 1);
