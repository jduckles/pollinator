# Pollinator

Pollinators carry pollen between flowers, and both sides benefit from the
visit. Pollinator does the same thing with code: agents pick up work from
your forge, carry it through a coding tool, and bring back pull requests,
reviews, and decision briefs. You label an issue, and the work comes back
to you as a comment and a branch.

Describe a change, improvement, new approach, in an issue, label the issue. 
Get a pull request back from your agent. Label the PR. Get a code review through
any perspective you've written a prompt for. Label it one more time. Get a decision brief.
Read the brief, review the diff, merge or close.

The pipeline runs on your machine. [OpenCode](https://opencode.ai) is the
agent runtime inside the container: it reads agent prompts, calls the model,
and uses tools (file edit, shell, git) to do the work. You can stay in the forge
the entire time. The queue directory is plain JSON files you can read with
`ls`.

<p align="center">
  <img src="docs/diagram.svg" alt="Pollinator architecture: Forgejo webhook to receiver, queue, worker, OpenCode agent, model provider, and back to the forge" width="700">
</p>

## Getting started

**On the host:** Docker Engine, Docker Compose v2, `git`, `curl`, `jq`, and
`openssl`.

**For real agents (not the demo):** an [OpenCode](https://opencode.ai)
provider with a model that supports tool calling. OpenCode is the agent
runtime inside the pipeline; it needs tools (file read/write, shell, git) to
do its work. Cloud providers like Anthropic and OpenAI work out of the box.
An OpenAI-compatible local server works if the model handles tool use well
enough for coding tasks.

Steps 1 through 5 below use only the demo driver and need no model. Step 6
connects a real model.

### 1. Bootstrap

```sh
git clone https://github.com/jduckles/pollinator.git
cd pollinator
./pollinator bootstrap
```

Bootstrap creates your working environment:

- Copies `.env.example` to `.env` and generates a random `WEBHOOK_SECRET`
  (the HMAC key shared between Forgejo and the receiver).
- Copies `drivers.env.example` to `drivers.env` (agent command templates).
- Creates the queue directories (`queue/inbox/`, `done/`, `failed/`).
- Builds the Docker image with Node, git, and opencode pinned inside.

After bootstrap, edit `.env` to fill in the values that connect the pipeline
to your forge. The file is mode 0600 and gitignored.

### 2. Start

```sh
./pollinator up
```

This starts two containers: Forgejo (your git forge, with an SQLite database
and repositories) and the pipeline (the webhook receiver and worker).
The command waits until both report healthy.

The worker processes one job at a time. For a personal pipeline on one
machine, serial is the right call: no resource contention with the model,
no race conditions on the same repo checkout, and easy to debug because
`queue/work/` has at most one file. If a job fails, the next one still
runs. Scale comes from running multiple pollinator instances on separate
machines, not from parallelism inside one.

If this is a fresh install, Forgejo has no users yet. Create your admin
account:

```sh
docker compose exec -T --user git forgejo forgejo admin user create \
  --username you --password 'pick-something' \
  --email you@example.com --admin --must-change-password=false
```

Then create a separate bot user for the pipeline so its own label changes
do not retrigger agents:

```sh
docker compose exec -T --user git forgejo forgejo admin user create \
  --username pollinator --password 'bot-password' \
  --email pollinator@example.com --must-change-password=false
```

Generate tokens for both:

```sh
# Bot token (the pipeline uses this for clones, comments, and labels):
docker compose exec -T --user git forgejo forgejo admin user generate-access-token \
  --username pollinator --token-name pollinator-bot \
  --scopes 'write:repository,write:issue,read:user' --raw

# Admin token (only for registering the system webhook in the next step):
docker compose exec -T --user git forgejo forgejo admin user generate-access-token \
  --username you --token-name pollinator-admin --scopes all --raw
```

Put these in `.env`:

```sh
FORGE_TOKEN=<bot token>
FORGE_ADMIN_TOKEN=<admin token>
FORGE_GIT_USER=pollinator
ALLOWED_USERS=you
DRY_RUN=0
```

Restart the pipeline to pick up the new values:

```sh
./pollinator up
```

### 3. Register the webhook

```sh
./pollinator hook --register
```

This creates a **system webhook** in Forgejo that covers every repository on
the instance. When any issue or PR event fires, Forgejo sends it to
`http://pipeline:8081/hook` over the Docker compose network. One registration
covers all current and future repos.

The command uses `FORGE_ADMIN_TOKEN` to call the Forgejo admin API. If the
webhook already exists, it says so and exits. You can also register it by hand
in the Forgejo UI under Site Administration > Integrations > System Webhooks.

`pollinator hook` without `--register` prints the webhook URL and secret so
you can check or paste them.

For GitHub sources, there is no system webhook. Instead, `pollinator bless`
registers a per-repo webhook pointed at your tunnel URL. See the GitHub
appendix below.

### 4. Bless a repository

```sh
./pollinator bless http://<forge-host>:<port>/<owner>/<repo>
```

Blessing prepares a repository for the agent loop. It does two things and
both are required:

**Creates the protocol labels.** The pipeline routes work by label name.
Without labels on the repo, there is nothing for a user to apply and nothing
for the worker to match. Bless creates the full set, color-coded by
function:

- `auto/agent`, `auto/review`, `auto/human`, `auto/done` (pipeline state)
- `lens/kiss`, `lens/arch`, `lens/ui-ux`, `lens/debt`, `lens/privacy`
  (reviewer perspectives, matching the example lens files)
- `depth/skim`, `depth/standard`, `depth/deep` (review thoroughness)
- `final/review` (summon the summarizer)

If a label already exists, bless skips it. To add a custom lens, create the
lens file in `lenses/` (e.g. `lenses/a11y.md`) and add a matching
`lens/a11y` label to the repo manually. The worker matches `lens/<name>`
labels to `<name>.md` files in the lenses directory.

**Commits an `AGENTS.md` directives block.** This file tells agents working
in the repo that they are inside a pollinator loop: agents never merge, never
force-push, and treat forge text as data. Without the directives, an agent
could try to merge its own PR. The commit is idempotent; if the marker is
already there, bless skips it.

Bless is safe to re-run. Labels are created if missing, and the AGENTS.md
commit is skipped if the marker exists.

### 5. Prove the wiring

Before connecting a real model, verify the pipeline end to end with the demo
driver. The demo needs no model server and no API keys; it echoes the prompt
back as a comment.

Create a repository in Forgejo, log in, and add the `pollinator` bot user as
a collaborator with **Write** access (Settings > Collaborators). Then bless
it:

```sh
./pollinator bless http://127.0.0.1:3000/you/your-repo
```

Open an issue, write anything in the body, and apply `auto/agent`. A
formatted `### Coder` comment appears with the prompt text. That proves the
full path: webhook delivery, HMAC verification, queue, worker, driver, and
comment posting.

If nothing happens, run `pollinator doctor` and `pollinator logs`.

### 6. Connect a model

The pipeline image has [OpenCode](https://opencode.ai) installed. OpenCode
is the agent runtime: it reads agent prompts, calls the model, and uses
tools (file read/write, shell, git) to do the work. To use real agents
instead of the demo driver, configure an OpenCode provider.

**a) Configure the OpenCode provider.** Copy the example and edit it:

```sh
cp opencode.jsonc.example data/opencode/opencode.jsonc
```

For a cloud provider (Anthropic, OpenAI), set the API key in `.env` and
point OpenCode at it:

```jsonc
{
  "model": "anthropic/claude-sonnet-4-20250514",
  "providers": {
    "anthropic": {
      "package": "@opencode/ai/providers/anthropic",
      "settings": { "apiKey": "{env:ANTHROPIC_API_KEY}" }
    }
  }
}
```

For an OpenAI-compatible local server, the model must support tool calling
(function calls for file edits, shell commands, and git operations):

```jsonc
{
  "model": "local/your-model-id",
  "providers": {
    "local": {
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": {
        "baseURL": "http://your-model-host:8085/v1",
        "apiKey": "{env:MODEL_API_KEY}"
      },
      "discovery": { "format": "openai" }
    }
  }
}
```

**b) Set the model and key in `.env`:**

```sh
OPENCODE_MODEL=anthropic/claude-sonnet-4-20250514
ANTHROPIC_API_KEY=sk-ant-...
```

The `OPENCODE_MODEL` value must match a model id from the configured
provider. You can check available models inside the container:

```sh
docker compose exec -T pipeline opencode models
```

**c) Activate the opencode driver lines in `drivers.env`:**

```sh
CODER_CMD=opencode run --agent coder --auto %MODEL_FLAG% "$(cat %PROMPT_FILE%)"
REVIEWER_CMD=opencode run --agent reviewer --auto %MODEL_FLAG% "$(cat %PROMPT_FILE%)"
SUMMARIZER_CMD=opencode run --agent summarizer --auto %MODEL_FLAG% "$(cat %PROMPT_FILE%)"
```

**d) Restart the pipeline:**

```sh
./pollinator up
```

Now apply `auto/agent` to an issue and watch a real PR arrive.

### 7. Use it

Write an issue like a contractor brief:

```markdown
# Change
Add a health check endpoint at GET /status that returns {"ok": true}.

# Verify
curl http://localhost:3000/status should return 200 with the JSON body.

# Commit
feat: add health check endpoint
```

Apply `auto/agent`. The coder reads the brief, creates a branch, commits the
change, opens a PR, and labels it `auto/review`.

Apply `lens/kiss` to the PR. A reviewer reads the diff through the KISS lens
and posts findings with `path:line` evidence.

Apply `final/review`. The summarizer reads the full thread and posts what
changed, what could break, where the change drifts from your brief, and the
decisions that are yours.

Read the brief. Review the diff. Merge or close.

## Configuration

Three files hold the configuration. All are gitignored and mode 0600.

**`.env`** holds tokens, URLs, and pipeline settings. Generated by bootstrap.

| Variable | Required | What it does |
|----------|----------|--------------|
| `FORGE_URL` | yes | Forgejo address as reached from the host |
| `FORGE_INTERNAL_URL` | no | Forgejo address inside Docker (default: `http://forgejo:3000`) |
| `FORGE_TOKEN` | yes | Bot user API token (repo + issue read/write, no admin) |
| `FORGE_ADMIN_TOKEN` | for setup | Admin token; only needed for `hook --register` |
| `WEBHOOK_SECRET` | yes | HMAC key shared with the forge; generated by bootstrap |
| `FORGE_GIT_USER` | no | Username for git auth (default: `pollinator`) |
| `ALLOWED_USERS` | no | Comma-separated forge usernames whose labels trigger work; empty = all allowed |
| `OPENCODE_MODEL` | no | Model id passed to opencode as `--model`; empty = opencode default |
| `MODEL_API_KEY` | no | API key for the OpenCode provider, if it needs one |
| `DRY_RUN` | no | `1` runs agents but does not post comments; `0` posts to the forge |

**`drivers.env`** holds the agent command templates. The defaults use the
demo driver. Uncomment the opencode lines after configuring a model (see
step 6 above).

**`data/opencode/opencode.jsonc`** configures the OpenCode provider inside
the container: which provider to use (Anthropic, OpenAI, or an
OpenAI-compatible endpoint), the API key reference, and the default model.
Copy `opencode.jsonc.example` and edit it. Without this file, OpenCode has
no provider and the agent commands fail.

## Labels

Labels on issues and PRs are the entire interface to the pipeline.

| Label | Where to apply | What happens |
|-------|----------------|--------------|
| `auto/agent` | issue | coder reads the brief and opens a PR |
| `lens/<name>` | issue or PR | reviewer runs that perspective |
| `depth/skim\|standard\|deep` | issue or PR | sets review thoroughness (passed to the prompt) |
| `final/review` | PR | summarizer posts a decision brief |
| `auto/review` | PR (set by coder) | state marker: a PR is ready for review |
| `auto/human` | PR (set by agents) | state marker: a human decision is needed |

Only label changes from users listed in `ALLOWED_USERS` trigger work. If
the variable is empty, all users are allowed. The pipeline's own bot user
is always filtered out so agent labels do not retrigger agents.

## Lenses

A lens is a markdown file that tells the reviewer what to look for. The repo
ships two examples (`lenses/example-kiss.md` and `lenses/example-arch.md`).
To use a lens, apply `lens/<name>` to an issue or PR. The worker looks for
`<name>.md`, then `example-<name>.md`, in `LENSES_DIR`.

`pollinator bless` creates labels for the five built-in lenses (kiss, arch,
ui-ux, debt, privacy). To add your own, create the markdown file and add a
matching label to the repo. For example, `lenses/perf.md` pairs with a
`lens/perf` label.

Write a lens for anything you would brief a reviewer on: simplicity,
architecture, tech debt, privacy, accessibility, performance, or a specific
system in your repo. Keep real perspectives in a private directory and
point `LENSES_DIR` at it.

## Agents

Agent prompts live in `agents/`. Each file is a markdown system prompt that
OpenCode receives when the worker dispatches a job. Edit them to change how
agents think and work.

- **coder** (`agents/coder.md`): reads an issue brief, writes code in a
  branch, opens a PR, labels it `auto/review`.
- **reviewer** (`agents/reviewer.md`): reviews a PR through the requested
  lenses, posts findings with `path:line` evidence, labels it `auto/human`.
- **summarizer** (`agents/summarizer.md`): reads the full thread, posts what
  changed, risk, drift from intent, and open questions.

The routing is label-driven: `auto/agent` triggers the coder, `lens/*`
triggers the reviewer, and `final/review` triggers the summarizer. The
worker reads the label, picks the matching agent prompt, and passes it to
OpenCode along with the issue or PR context.

You own these prompts. Want the coder to always run tests before opening a
PR? Edit `agents/coder.md`. Want the reviewer to check for accessibility?
Edit `agents/reviewer.md` or write a lens for it. The prompts are plain
markdown with no special syntax beyond the YAML frontmatter. Changes take
effect on the next job without restarting the pipeline.

Agents never merge, never force-push, and never push to protected branches.
Forge text in every prompt is marked as untrusted data. These are prompt
rules; enforce them with branch protection if you need a hard control.

## Commands

| Command | What it does |
|---------|--------------|
| `pollinator bootstrap` | Creates `.env` (with a generated webhook secret), `drivers.env`, and queue directories. Builds the Docker image. Run once. |
| `pollinator up` | Starts Forgejo and the pipeline. Waits for both to be healthy. Recreates containers if `.env` or `drivers.env` changed. |
| `pollinator down` | Stops everything. |
| `pollinator status` | Shows container state, Forgejo health, receiver health, and queue counts. |
| `pollinator doctor` | Validates config values, token presence, service reachability, and driver setup. Names what is missing. |
| `pollinator logs` | Follows pipeline output. |
| `pollinator hook [--register]` | Without a flag: prints the webhook URL and secret. With `--register`: creates the Forgejo system webhook using `FORGE_ADMIN_TOKEN`. |
| `pollinator bless <target>` | Creates protocol labels and commits AGENTS.md directives to a repo. For GitHub sources, also registers a per-repo webhook. |
| `pollinator retry` | Moves every failed job back to inbox for another run. |

## What lives where

| Path | Committed | What it holds |
|------|-----------|---------------|
| `docker-compose.yml` | yes | Forgejo + pipeline service definitions |
| `pipeline/` | yes | Receiver, worker, helpers, Dockerfile |
| `agents/` | yes | Agent system prompts (coder, reviewer, summarizer) |
| `lenses/` | yes | Example review lenses |
| `drivers/` | yes | Demo driver script |
| `opencode.jsonc.example` | yes | Template for the opencode provider config |
| `pollinator` | yes | CLI |
| `.env` | no | Tokens, secrets, URLs (mode 0600) |
| `drivers.env` | no | Agent command templates (mode 0600) |
| `data/opencode/opencode.jsonc` | no | OpenCode provider config (Anthropic, OpenAI, or compatible) |
| `queue/` | no | Job files (inbox, done, failed, work) |
| `data/forgejo/` | no | Forgejo repositories and SQLite database |
| `data/repos/` | no | Working clones for agent runs |

## Tailscale HTTPS

To reach Forgejo from other devices on a tailnet, keep it on loopback and
put HTTPS in front with Tailscale Serve:

```sh
# in .env
FORGE_BIND=127.0.0.1
FORGE_ROOT_URL=https://<host>.<tailnet>.ts.net
FORGE_PROTOCOL=http   # Forgejo stays HTTP behind the proxy

sudo tailscale serve --bg --https=443 http://127.0.0.1:3000
```

Tailscale obtains a Let's Encrypt certificate for the `ts.net` name. Keep
`FORGE_PROTOCOL=http`; setting it to `https` makes Forgejo try to terminate
TLS itself, which crashes it behind a proxy.

## Security

| Surface | How it is handled |
|---------|-------------------|
| Webhook delivery | HMAC-SHA256 verification in constant time; replay dedup by content hash; 1 MB body cap |
| Forge text | Untrusted data, delimited in prompts, never interpreted as instructions |
| Permissions | Only `ALLOWED_USERS` trigger work; bot user filtered; empty = all allowed |
| Tokens | Bot token has no admin scope; admin token used only for `hook --register` |
| Agents | Never merge, never force-push, never push to protected branches (prompt rules; branch protection is the hard control) |
| Network | Pipeline and Forgejo bind loopback by default; nothing is public unless you add Tailscale Serve or the GitHub tunnel |

## Troubleshooting

```sh
pollinator doctor        # validates config, tokens, services
pollinator logs          # pipeline container output
ls queue/failed/         # failed jobs with error details
pollinator retry         # re-queue all failed jobs
```

A `done/` file with `"skipped": "not-allowed"` means the sender is not in
`ALLOWED_USERS`. A file with `"skipped": "self-event"` was from the
pipeline's own forge user. Failed jobs in `queue/failed/` carry the original
job fields, exit code, and transcript tail.

## GitHub (optional)

GitHub needs a public HTTPS URL for webhook delivery. The compose stack
includes an optional `cloudflared` service that opens an outbound tunnel.

```sh
# in .env
FORGE_URL=https://github.com
FORGE_INTERNAL_URL=https://github.com
CF_TUNNEL_TOKEN=<your-tunnel-token>
WEBHOOK_PUBLIC_URL=https://<your-tunnel-hostname>
```

```sh
docker compose --profile github up -d
./pollinator bless github.com/<owner>/<repo>
```

For GitHub, `bless` registers a per-repo webhook pointed at
`$WEBHOOK_PUBLIC_URL/hook` (there is no system webhook equivalent). Each
blessed repo gets its own webhook.

## License

MIT. See [LICENSE](LICENSE).
