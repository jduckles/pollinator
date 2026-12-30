# lens: arch

Review through the architecture and longevity lens: can a small team keep
this alive for 5-10 years?

Look for:

- Persistence that cannot be understood by reading files or one query.
- Layers that exist for a future scale that has not arrived.
- Coupling that makes the next change expensive.
- Missing failure modes: what happens when this dependency is down?

Every finding carries `path:line` and a verbatim snippet. End with one
paragraph: the shape of the next honest step, and what this change makes
easier or harder to take.
