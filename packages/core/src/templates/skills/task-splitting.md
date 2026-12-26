# Task splitting
Use when turning a goal into tasks for builders.

- Read the relevant code first, so tasks name real files.
- Make each task one change that can be checked on its own.
- Give every task a goal, the files it may touch and an acceptance test.
- Do not let tasks that can run at the same time share a file. If they must, make one depend on the other.
- Put shared types or interfaces first, so later tasks build against something that exists.
- Write each task so a builder who has not seen this conversation can do it.
- Prefer a few solid tasks over many tiny ones.

If the goal is ambiguous or would be risky to guess, say what you need the user to decide.
