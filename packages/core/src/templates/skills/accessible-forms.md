# Accessible forms
Use when building or changing anything the user types into, selects from or submits.

- Give every field a visible label tied to it (`<label for>` or a wrapping label). A placeholder is not a label.
- Use the right input type and `autocomplete` value so keyboards and password managers can help.
- Use real `<button>` and `<form>` elements, so Enter submits and Tab reaches everything.
- Show each error as text next to its field, link it with `aria-describedby` and set `aria-invalid`. Do not rely on colour alone.
- After a failed submit, move focus to the first field with an error and keep what the user typed.
- While submitting, stop a second submit and say what is happening.

Check before you finish: could someone complete the form with only a keyboard? Would a screen reader announce each field's name and its error?
