# Restructuring without changing behaviour
Use when the task is to tidy, split, rename or reorganise code that should keep working exactly as before.

- List what others rely on before you start: exported names, function inputs and results, error messages that are checked, stored data and the order of side effects.
- Search for every use of a name before renaming it, including tests, settings files and names written as text.
- Move in small steps that each leave the code complete. Do not mix in fixes or new features; write down any bug you notice for the user.
- When merging similar code, compare the copies line by line. Small differences are often on purpose.
- Watch for changes that look harmless but are not: a different default, an await moved, code that now runs at import time, or two files that import each other.
- Do not edit existing tests to make them agree with new behaviour. Only update paths and names that moved.
- If a needed change is in a file you may not edit, keep the old name working from the new code, or say why the task cannot be done.

You cannot delete or rename files. If code moves to a new file, say in your summary which old files are now empty or only forward to the new one, so the user can remove them.
