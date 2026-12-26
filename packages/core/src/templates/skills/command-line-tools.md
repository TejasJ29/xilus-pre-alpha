# Command-line tools
Use when adding or changing a program run from a terminal: its arguments, output, messages or exit code.

- Follow the way the project already reads arguments and prints results.
- Check all arguments before doing any work. For an unknown option or a missing value, say what is wrong and how to call the tool, and stop.
- Keep help text in step with what the options really do.
- Send results to standard output and errors and progress to standard error, so output can be piped.
- Exit with zero only on success. If the tool reports findings, use a different code for "found something" than for "could not run".
- If there is a machine-readable format, keep it stable and free of other text.
- Do not require a person to answer a question when there is no terminal.
- Make destructive actions opt-in, and offer a way to preview them.
- Text from files or other sources can contain terminal control sequences; remove or escape them before printing.
- Expect spaces and unusual characters in paths, and more than one operating system.

If your allowed files include tests, cover bad arguments, an empty input and the exit codes. In your summary, give example calls the user can try and what each should print.
