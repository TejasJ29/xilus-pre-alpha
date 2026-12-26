# Changing a shared format or interface
Use when the task changes something other code or people depend on, such as an output file's columns, a response's fields, a function's signature or a stored record.

- Find every reader and writer first. Search for field and column names written as text, not only for type or function names.
- Prefer adding over changing: a new optional field or column usually breaks nothing, while removing, renaming or changing the meaning or unit of one does.
- A change of meaning with the same name is the hardest to notice. Give it a new name instead.
- Old data and old clients may still exist. Make new code accept the old form, with a sensible default for what is missing.
- When a version number is part of the format, raise it and handle versions you do not know by refusing clearly.
- Update types, checks, sample data and documentation in your allowed files to match.
- If a reader lives in a file you may not change, keep the old form working or say that the task cannot be done safely.

If your allowed files include tests, cover both reading an old example and writing the new form. In your summary, state plainly what changed, who is affected and anything the user must convert or update by hand.
