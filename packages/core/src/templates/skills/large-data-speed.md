# Speed and large data
Use when the task is about something being slow or running out of memory, or the code must handle much more data than a small sample.

- Find out how large the input can get, and reason about where time and memory go before changing anything. You cannot measure, so say which part you suspect and why.
- Look first for work that grows with the square of the input: a search inside a loop, repeated joins, or a list built up by copying it each time. A map or set often fixes the first.
- Do repeated work once: move it out of the loop or keep the result, and know when that result goes stale.
- Read only the columns and rows you need, and filter and aggregate early, in the database or the data tool instead of one row at a time.
- Process large files in pieces instead of loading them whole.
- Put limits on caches and on how many things run at the same time.
- Do not trade away correctness: results, order and rounding must stay the same, or say where they differ.
- Do not make readable code obscure for a part that runs rarely or on little data.

If your allowed files include tests, check that the output is unchanged on a small sample. In your summary, tell the user what to time, with which input size, and what improvement you expect but have not measured.
