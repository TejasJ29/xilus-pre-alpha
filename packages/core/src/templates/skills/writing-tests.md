# Writing tests
Use when adding or changing behaviour that the project can test.

- Follow the project's existing test style and put the test beside similar ones.
- Test behaviour a caller can see, not how the code is written inside.
- Cover the normal case, the edges and the failure case.
- For a bug fix, write the test so it would fail without the fix.
- Name each test after what should happen.
- Keep tests independent: no shared state, real network, real clock or order between them.
- Never weaken or delete a test to make it pass. If a test seems wrong, say so in your report.

If you could not run the tests, say that they have not been run.
