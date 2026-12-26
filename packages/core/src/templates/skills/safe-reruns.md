# Safe repeats and concurrent runs
Use when work such as a job, import, event handler or payment step could run twice, stop halfway or run at the same time as itself.

- Ask what happens if this runs twice in a row, and if it stops after each step.
- Make a repeat harmless: give each piece of work a stable id, and record that it is done in the same transaction as its effect.
- Prefer "set to this value" or "insert unless it exists" over "add one more".
- Do not check and then write as two separate steps when others can write in between. Use a unique rule, a conditional update or a transaction.
- Write output to a temporary place and switch it into place when complete, so readers never see half a result.
- Keep track of progress so a restart continues or safely starts over, and do not mark work done before it is.
- Retry only failures that may pass on their own, with growing delays and a limit. Set aside what keeps failing, with the reason, instead of blocking the rest.
- Release locks on failure too, and give them an expiry if a crash could leave them behind.
- Effects that cannot be undone, such as sending mail or charging money, need their own record of having happened.

If your allowed files include tests, run the same work twice and once with a failure in the middle, and check that the end state is right.
