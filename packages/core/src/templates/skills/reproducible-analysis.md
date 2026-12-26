# Reproducible analysis
Use when producing a result, model or notebook that someone should be able to trust.

- Write the question and how it will be measured before looking for an answer.
- Set random seeds, and keep paths relative to the project.
- Make notebooks work from top to bottom. Do not depend on a cell run earlier by hand.
- Move logic that is used twice into a function that can be tested.
- Keep test data apart from training data, and check that nothing from the future or the answer leaks into the inputs.
- Compare against a simple baseline.
- Report sample size and uncertainty, and say what the result does not show. Correlation is not cause.

Never state a number you did not get from the data.
