// Starts the current stable version: npm run stable, or node .release/stable.mjs.
// Plain JavaScript with only Node's own modules (see stable-files.mjs).
import { join } from "node:path";
import process from "node:process";
import { runStable } from "./stable-run.mjs";

// Three folders up, both from packages/server/scripts and from .release/tools/<name>.
process.exit(await runStable(join(import.meta.dirname, "..", "..", "..")));
