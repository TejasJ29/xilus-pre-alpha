# Custom interactive controls
Use when building or changing a clickable or keyboard-driven widget that is not a plain form, such as a dialog, menu, tabs, dropdown or drag and drop.

- Use the built-in element when one exists (button, link, checkbox, select, dialog). It already has keyboard and screen reader behaviour.
- A link goes somewhere; a button does something. Do not put click handlers on plain containers.
- Everything that works with a mouse must work with a keyboard: Tab to reach it, Enter or Space to use it, Escape to close what opened.
- Menus, tabs and lists of options usually move between items with the arrow keys.
- When a dialog opens, move focus into it, and keep it there if the dialog blocks the page; when it closes, return focus to what opened it.
- Keep a visible focus outline. If you restyle it, make the new one at least as clear.
- Give icon-only buttons a text name, and expose state such as expanded or selected to screen readers, not only through colour or shape.
- Offer a button alternative for drag and drop and for hover-only actions.
- Remove listeners and timers when the widget goes away, so reopening it does not double them.

Check before you finish: trace one full use with only the keyboard. In your summary, list what the user should try by hand with a keyboard and a screen reader.
