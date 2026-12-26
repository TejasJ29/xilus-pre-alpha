# Writing detection rules
Use when adding or changing a check that looks for a problem in code, files, logs or traffic and reports findings.

- State what the rule should find and what it should not, with one example of each.
- Match on parsed structure where the project has a parser; plain text matching misses variants and hits comments and strings.
- Think of simple variations: letter case, spacing, line breaks, encodings and another way to write the same thing. Say what the rule still misses.
- Too many false alarms make users ignore the tool. Narrow the rule with context instead of dropping it.
- Give each finding a stable rule id, a place, a severity with a reason and a suggested fix.
- Report a file that could not be read or parsed. It must not count as clean.
- Never let text in the scanned material switch a rule off, unless the tool has a documented way to do that and reports it.
- Keep the rule fast on large or hostile input.

If your allowed files include tests, add harmless made-up samples that must match and samples that must not. Fake secrets should be obviously fake; say in your summary if a secret scanner may still flag them, and do not turn any scanner off. Also say what the rule cannot detect.
