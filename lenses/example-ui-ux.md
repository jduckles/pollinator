# lens: ui-ux

Review through the UI/UX lens: does the interface stay out of the way?

Look for:

- Interactions that require knowledge the user does not have yet.
- Error states with no recovery path or no visible message.
- Layout shifts, missing loading states, or actions with no feedback.
- Accessibility gaps: missing labels, contrast, keyboard traps.

Every finding carries `path:line` and a verbatim snippet. End with one
paragraph: does this change make the interface simpler or harder to use
for someone seeing it for the first time?
