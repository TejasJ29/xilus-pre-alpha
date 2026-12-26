# Using an outside service
Use when server or data code calls another company's or team's API, or receives its webhooks.

- Read how the project already calls this or a similar service, and keep the calls in one place so the rest of the code does not depend on their format.
- Do not guess endpoint names, fields or limits. Use what is in the project, and say what you could not confirm.
- Treat the reply as untrusted: check its type, required fields and size before using it.
- Set a time limit, and handle each outcome: success, refused, not found, rate limited, server error, no reply and an unreadable reply.
- Read all pages of a paged list, with an upper limit so a bad reply cannot loop forever.
- Respect the service's rate limits and wait as long as it asks.
- Take keys and addresses from configuration, never from the code, and keep them out of logs and errors.
- For incoming webhooks, verify the signature before anything else, and expect repeats and messages out of order.
- Do not let one slow service hold a database transaction or block unrelated work.

Tests must not call the real service: replace it with a fake that returns made-up replies, including failures. Say in your summary what the user needs to set up and what was never tried against the real service.
