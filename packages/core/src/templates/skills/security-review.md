# Security review
Use when a change handles input, files, processes, the network, sign-in or secrets.

- Trace each piece of outside data from where it enters to where it is used.
- Look for injection into commands, queries, HTML and file paths.
- Check that every action verifies who is asking and whether they may do it.
- Look for secrets or personal data in code, tests, logs and error messages.
- Check what listens on the network. Local tools should bind to localhost only.
- Look for missing size and time limits, and for checks that allow the action when they fail.
- Look closely at new dependencies and anything that weakens an existing check.

Report only what you can tie to a line in the code, with how it could be reproduced and how bad it is. Say when you are unsure.
