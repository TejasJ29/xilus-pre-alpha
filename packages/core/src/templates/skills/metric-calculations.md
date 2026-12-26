# Calculating measures and totals
Use when computing counts, sums, averages, rates, percentages or money from records.

- Write down the exact definition first: what is counted, what it is divided by, which rows are left out and over what period.
- After a join, check that rows were not multiplied; a repeated row inflates sums and counts. Know whether you are counting rows or distinct things.
- Decide what missing values mean. Leaving them out and treating them as zero give different answers.
- Handle an empty group and division by zero on purpose, and show "no data" instead of zero.
- The average of group rates is usually not the overall rate. Add up the parts, then divide.
- Use the median as well as the mean when a few large values can dominate.
- Keep percent and percentage points apart.
- Do not compare a part-finished period with a full one without saying so, and fix the time zone that decides which day something belongs to.
- Keep money in whole smallest units or a decimal type, and never add different currencies or units.
- Round only for display, at the end.

If your allowed files include tests, use a tiny made-up sample where you have worked out the answer by hand, including a missing value and an empty group. State your definition in your summary so the user can confirm it.
