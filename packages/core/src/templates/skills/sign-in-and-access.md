# Sign-in and access control
Use when working on accounts, passwords, sessions, tokens or rules about who may see or change something.

- Use the sign-in library or functions the project already has. Do not invent your own encryption, password storage or token format.
- Passwords are stored only with a slow hashing method made for passwords, never as plain text or a fast hash.
- Make session ids and reset tokens with a cryptographically secure random source, give them an expiry, and make sign-out and password change end them.
- Cookies that hold a session should be HttpOnly, Secure and SameSite. Requests that change data with cookies also need protection against cross-site request forgery.
- Check on the server, for every request, that this user may act on this particular record. Knowing its id is not permission.
- Take the user's identity and role from the verified session, never from the request body or address.
- Deny by default: when a rule is missing or a check fails, refuse.
- Answer a failed sign-in the same way whether or not the account exists, and limit repeated attempts.
- Keep passwords and tokens out of logs, addresses and error messages.

If your allowed files include tests, cover: signed out, signed in as someone else, expired session and the allowed case. List in your summary any rule you had to assume.
