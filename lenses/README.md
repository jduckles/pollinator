# Lenses

A lens is a markdown file holding one review perspective. Label an issue or
PR `lens/<name>` and the reviewer agent receives that lens's text with the
job prompt.

The public repo ships two examples:

- `example-kiss.md`: simplicity pressure
- `example-arch.md`: architecture and longevity

The worker looks for `lens/<name>` as `<name>.md`, then `example-<name>.md`,
in `$POLLINATOR_LENSES_DIR` (default `./lenses`). Point
`POLLINATOR_LENSES_DIR` at a private directory to keep your real perspectives
out of this repo; the examples stay as fallbacks.

Write lenses the way you would brief a reviewer: what to look for, what
evidence to carry (`path:line`), what verdict shape to return. Keep each
under a page.
