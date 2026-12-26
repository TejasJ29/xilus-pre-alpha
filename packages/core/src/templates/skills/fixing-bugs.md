# Fixing a reported bug
Use when the task says that something which should already work is broken, wrong or crashing.

- Find the code that produces the wrong result and follow it backwards to where the bad value or state first appears. Fix it there, not where it shows up.
- Before changing anything, be able to say in one sentence why it happens. If you only have a guess, keep reading.
- Look for the same mistake elsewhere, such as copied code or other callers of the same function. Fix what the task covers and name the rest in your summary.
- Watch for usual causes: a missing or empty value, an off-by-one limit, something not awaited, stale stored data, two things changing the same state, and time zones.
- Do not hide the symptom with a catch that ignores the error, a special case for the one reported input, or a delay.
- Check who depends on the old behaviour before changing it.
- If your allowed files include tests, add one that uses the reported case and would fail without your fix.

You cannot run the program, so say in your summary what you believe caused the bug, what you changed, and the steps the user can follow to see that it is gone. If you could not find the cause, change nothing and say what you looked at.
