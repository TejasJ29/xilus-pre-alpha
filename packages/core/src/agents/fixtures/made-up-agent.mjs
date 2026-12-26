// A made-up command-line agent for tests. It prints its own format, not Claude's:
//   {"kind":"hello","abilities":[...]}, {"kind":"say","words":"..."},
//   {"kind":"did","target":"file"}, {"kind":"bye","words":"...","happy":true}
// Usage: made-up-agent.mjs version | made-up-agent.mjs work <behaviour as JSON> brain=<model>
// The prompt comes on stdin. For the behaviour see MadeUpBehaviour in ../test-helpers.ts.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import process from "node:process";
import { setInterval } from "node:timers";

const [command, behaviourJson] = process.argv.slice(2);
const print = (line) => process.stdout.write(JSON.stringify(line) + "\n");

if (command === "version") {
  process.stdout.write("scribble 1.0\n");
} else {
  let prompt = "";
  for await (const chunk of process.stdin) prompt += chunk;
  const does = JSON.parse(behaviourJson);
  if (does.recordFile) {
    const record = { prompt, args: process.argv.slice(3), env: Object.keys(process.env), cwd: process.cwd() };
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- path given by our own test
    writeFileSync(does.recordFile, JSON.stringify(record));
  }
  process.stdout.write("Scribble CLI, not JSON\n");
  if (does.abilities !== null) print({ kind: "hello", abilities: does.abilities ?? ["look", "scribble"] });
  if (does.say) print({ kind: "say", words: does.say });
  for (const [path, text] of Object.entries(does.write ?? {})) {
    /* eslint-disable security/detect-non-literal-fs-filename -- paths given by our own test */
    mkdirSync(dirname(path), { recursive: true });
    if (path === ".git") rmSync(path); // hidden on Windows, which refuses to write over it
    writeFileSync(path, text);
    /* eslint-enable security/detect-non-literal-fs-filename */
    print({ kind: "did", target: path });
  }
  if (does.hang) setInterval(() => {}, 1000);
  else {
    print({ kind: "bye", words: "finished", happy: !does.failed });
    process.exitCode = does.exit ?? 0;
  }
}
