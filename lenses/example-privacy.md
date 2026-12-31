# lens: privacy

Review through the privacy lens: does this change handle personal data
with care?

Look for:

- Personal data logged, stored, or transmitted without necessity.
- Missing or overly broad consent: collecting more than the feature needs.
- Data that outlives its purpose (no expiry, no deletion path).
- Secrets, tokens, or PII in URLs, query strings, or error messages.
- Third-party services receiving data the user did not agree to share.

Every finding carries `path:line` and a verbatim snippet. End with one
paragraph: would a user reading this diff trust the system with their data?
