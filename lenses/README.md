# Lenses and depths

A **lens** is a markdown file holding one review perspective. Label a PR
`lens/<name>` and the reviewer agent receives that lens's instructions
with the job prompt.

A **depth** is a markdown file that controls how thorough the review is.
Label a PR `depth/skim`, `depth/standard`, or `depth/deep` to set it.
Default is standard.

## Shipped lenses

| Label | File | Perspective |
|-------|------|-------------|
| `lens/kiss` | `example-kiss.md` | Simplicity pressure |
| `lens/arch` | `example-arch.md` | Architecture and longevity |
| `lens/ui-ux` | `example-ui-ux.md` | Interface usability and accessibility |
| `lens/debt` | `example-debt.md` | Tech debt and maintainability |
| `lens/privacy` | `example-privacy.md` | Personal data handling |

## Shipped depths

| Label | File | Behavior |
|-------|------|----------|
| `depth/skim` | `depth-skim.md` | One pass, obvious problems only |
| `depth/standard` | `depth-standard.md` | Full lens passes with findings |
| `depth/deep` | `depth-deep.md` | All lenses, iteration, consolidated findings |

## Adding a lens

```sh
./pollinator lens new a11y
```

This drops `lenses/a11y.md` from a template. Edit it, rebuild the job
image, and add the label to your repo:

```sh
docker build -t pollinator-runner:latest ./pipeline
```

The lens file name must match the label: `lens/a11y` loads `a11y.md`
(then falls back to `example-a11y.md`).

## Listing what is available

```sh
./pollinator lens list
```

## Private lenses

Set `POLLINATOR_LENSES_DIR` to a directory outside this repo. The shipped
examples stay as fallbacks; your files take priority by name.

## Writing a good lens

Brief the reviewer the way you would brief a person: what to look for,
what evidence to carry (`path:line` and a verbatim snippet), and what
verdict shape to return. Keep each lens under a page.
