# Loading, empty and error states
Use when a screen shows data that has to be fetched, saved or computed.

- List the states first: loading, empty, loaded, failed, and saving if the user can change things.
- Model them as one status value, so two cannot be true at once.
- Empty is not an error. Say what would appear here and how to add it.
- An error message says what failed and what the user can do, with a way to retry. Do not show raw stack traces.
- Keep the user's input and the old data when a refresh or save fails.
- Ignore a slow response that arrives after a newer request, so old data cannot overwrite new.

Check before you finish: walk through each state in the code and confirm something sensible is shown for it.
