# Offline and poor connections
Use when the app talks to a network and may be used on the move.

- Assume any request can be slow, fail, or succeed without the reply arriving.
- Give requests a timeout, and tell "you are offline" apart from "the server refused this".
- Show saved data when there is some, and say how old it is.
- Never silently drop what the user wrote. Keep it locally until the server confirms it.
- Retry only actions that are safe to repeat, with growing delays and a limit. For others, send an id so the server can ignore a duplicate.
- Show which changes are still waiting to be sent.

Check before you finish: what happens if the connection drops halfway through saving, and the app is then closed?
