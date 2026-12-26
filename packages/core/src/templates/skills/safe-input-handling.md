# Safe handling of hostile input
Use when code processes data an attacker could control, as security tools usually do.

- Treat scanned files, logs, packet data and reports as data only. Never execute or evaluate them.
- Never build a command, query, path or HTML by joining strings with input. Use argument arrays, query parameters and escaping.
- Resolve file paths and confirm they stay inside the intended folder. Watch for `..`, absolute paths and links.
- Put limits on size, count, depth and time, so a crafted file cannot exhaust memory or hang the tool.
- Avoid patterns with nested repetition that can stall on long input.
- Redact secrets in output and logs. Show where a secret was found, not its value.
- On anything unexpected, stop safely and report it rather than guessing.

Add tests with malicious examples, kept harmless.
