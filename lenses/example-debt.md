# lens: debt

Review through the tech-debt lens: does this change leave the codebase
easier or harder to work in next week?

Look for:

- Duplicated logic that should be one function.
- TODOs, FIXMEs, or commented-out code that shipped without a ticket.
- Tests that pass by accident (asserting the wrong thing, mocking too much).
- Names that lie: a function called `validate` that also saves.

Every finding carries `path:line` and a verbatim snippet. End with one
paragraph: the single highest-leverage cleanup the author could do in
this PR before merging.
