# Input validation
Use when code receives data from a user, a request, a file or another service.

- Validate at the boundary, once, and pass only the checked result further in.
- Treat the value as unknown until checked: its type, required fields, length or size limits and allowed range.
- Accept what is expected (an allow list) rather than trying to block what is bad.
- Check array lengths and nesting, and reject numbers that are not finite.
- Reject unknown keys that could change behaviour, and never merge raw input into objects.
- Check on the server even if the browser already checked.
- Say which field was wrong, without echoing secrets back.

Add tests for: missing, wrong type, empty, too long, just inside the limit, and one hostile value.
