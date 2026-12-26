# API errors
Use when adding or changing an endpoint or any function other code calls over a boundary.

- Pick the status by cause: 400 bad input, 401 not signed in, 403 not allowed, 404 not found, 409 conflicts with current state, 500 our fault.
- Return errors in the same shape the project already uses, with a short message the caller can act on.
- Check permission and existence before changing anything.
- Do not send stack traces, queries, file paths or secrets to the caller. Log the detail on the server, without secrets.
- Do not catch an error only to ignore it. Handle it or let it reach the one place that reports it.
- If several writes must happen together, use a transaction so a failure leaves nothing half done.

Add a test for each error path, including that nothing changed when the request was refused.
