# Data cleaning
Use when loading, joining or reshaping data.

- Never edit the raw data. Read it and write cleaned data somewhere else.
- State what each column should be: type, unit, allowed values, and whether it may be missing.
- Decide on purpose what to do with missing values, duplicates and outliers, and write the reason next to the code.
- Parse dates with an explicit format and time zone. Keep identifiers as text so leading zeros survive.
- Count rows before and after every filter and join. An unexpected change is a bug.
- Reject or set aside bad rows visibly. Do not drop them silently.

Add tests with a tiny made-up sample containing a missing value, a duplicate and a malformed row.
