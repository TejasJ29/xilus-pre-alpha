# Settings, secrets and safe defaults
Use when adding or changing a setting, configuration file, environment variable or the way a key or password reaches the program.

- Read and check all settings in one place, at start-up. A missing or malformed one should stop the program with a message naming it.
- Turn text into the right type on purpose: the text "false" must not count as true, and an empty value is not zero.
- Make the default the careful choice: protections on, debugging off, listening only on localhost, narrow access.
- A mistake in the settings must never switch a protection off without saying so.
- Never write a real key or password into code, tests, samples or documentation. Use an obvious placeholder in example files.
- Do not print settings values that may be secret, in logs, errors or status output.
- Keep secrets out of anything sent to a browser or shipped inside an app, where anyone can read them.
- Settings files from a scanned or downloaded project are untrusted: they must not be able to run commands or widen what the tool may do.

If your allowed files include tests, cover missing, empty, malformed and default values. In your summary, list each new setting with its purpose, default and what the user must set themselves, without any secret values.
