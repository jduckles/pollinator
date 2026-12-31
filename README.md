# Pollinator

A private git forge with coding agents, in one `docker compose up`.

Pollinator wraps [Forgejo](https://forgejo.org) (a self-hosted git forge)
with a pre-configured [Actions](https://forgejo.org/docs/latest/admin/actions/)
runner and three agent prompts. The result: label an issue, get a pull
request. Label the PR, get a code review. Label it one more time, get a
decision brief. The whole loop happens on your machine, through your forge,
with a model you choose.

You can also connect it to a Forgejo you already run.

<p align="center">
  <img src="docs/diagram.svg" alt="Pollinator architecture: Forgejo with Actions triggers a runner, which runs OpenCode with agent prompts and a model provider, posting results back to the forge" width="700">
</p>

## What you get

**A git forge on your machine.** Repositories, issues, pull requests, code
review, SSH and HTTPS access, a web UI. Forgejo is a mature, actively
maintained fork of Gitea with a strong track record for self-hosting.

**An Actions runner.** Forgejo Actions is compatible with GitHub Actions
workflow syntax. The runner is pre-registered and runs jobs in isolated
containers. Use it for CI/CD, automation, or anything you would use GitHub
Actions for.

**Three coding agents.** The agent prompts ship in `agents/` and run via
[OpenCode](https://opencode.ai). They are plain markdown files you can
edit:

- **Coder** reads an issue brief, writes code, opens a PR.
- **Reviewer** reads a PR diff through a lens you pick (KISS, architecture,
  tech debt, privacy, or one you write), posts findings with `path:line`
  evidence.
- **Summarizer** reads the full thread and posts a decision brief: what
  changed, what could break, where the change drifts from your intent, and
  the decisions that are yours.

**GitHub mirroring.** Forgejo has built-in pull mirrors (GitHub is the
source, your forge keeps a synced copy) and push mirrors (your forge is
the source, GitHub gets a read-only backup). Pollinator wraps the API so
you can set them up from the CLI.

## Quick start

```sh
git clone https://github.com/jduckles/pollinator.git
cd pollinator
./pollinator bootstrap
./pollinator up
```

The bootstrap wizard asks two questions:

1. **Start a new Forgejo or connect to one you have?** If you pick "start
   here," pollinator runs Forgejo in Docker and manages it. If you pick
   "existing," you point it at your Forgejo URL and give it a bot token.

2. **How should it be reachable?** Localhost only, your Tailscale network
   (HTTP, encrypted by WireGuard), or Tailscale Serve (real HTTPS with a
   Let's Encrypt certificate).

The first `pollinator up` on a managed Forgejo creates the admin and bot
users, generates API tokens, and registers the runner. No manual user
creation needed.

## The label interface

Labels on issues and PRs are the entire interface to the agent loop.

| Label | Apply to | What happens |
|-------|----------|--------------|
| `auto/agent` | issue | Coder reads the brief, opens a PR |
| `lens/<name>` | PR | Reviewer runs that perspective |
| `depth/skim\|standard\|deep` | PR | Sets review thoroughness |
| `final/review` | PR | Summarizer posts a decision brief |

Write an issue like a contractor brief:

```markdown
## Change
Add a health check endpoint at GET /status that returns {"ok": true}.

## Verify
curl localhost:3000/status should return 200 with the JSON body.

## Commit
feat: add health check endpoint
```

Apply `auto/agent`. Read the PR. Apply `lens/kiss`. Read the review. Apply
`final/review`. Read the brief. Merge or close.

## Connecting a model

Without a model configured, agents run in demo mode (they echo the prompt
back as a comment, proving the wiring works). To connect a real model:

1. Set your API key as a repo secret in Forgejo (Settings > Actions > Secrets):
   `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, or `MODEL_API_KEY` for a local server.

2. Set `OPENCODE_MODEL` as a repo variable (Settings > Actions > Variables):
   ```
   OPENCODE_MODEL=anthropic/claude-sonnet-4-20250514
   ```

Or set `OPENCODE_MODEL` in `.env` before blessing and `bless` configures
it automatically.

For local model servers (OpenAI-compatible), copy `opencode.jsonc.example`
to `pipeline/opencode.jsonc`, edit it, and rebuild the job image:
```sh
docker build -t pollinator-runner:latest ./pipeline
```

The model needs tool-calling support (file read/write, shell, git). Cloud
providers work out of the box. Local models work if the tool-calling is
solid enough for coding tasks.

## Preparing a repository

```sh
./pollinator bless http://<forge-host>:<port>/<owner>/<repo>
```

Bless does three things:

1. **Creates protocol labels** for routing (auto/agent, lens/\*, depth/\*,
   final/review) and state tracking (auto/review, auto/human, auto/done).

2. **Commits a workflow file** (`.forgejo/workflows/pollinator.yml`) and
   AGENTS.md directives to the repo.

3. **Sets repo secrets and variables** so the workflow can post comments
   and call the model.

Bless is safe to re-run. Existing labels, workflow files, and secrets are
left alone.

## GitHub mirroring

Forgejo mirrors repos to and from GitHub. Pollinator wraps the API:

### Pull mirror (GitHub → Forgejo)

GitHub is the source of truth. Forgejo keeps a read-only copy that syncs
periodically. Use this to run agents against GitHub repos without giving
agents your GitHub credentials.

```sh
./pollinator mirror pull github.com/owner/repo
```

The repo appears on your Forgejo. Bless it, and agents can work on it.
Changes on GitHub flow in automatically. The Forgejo copy is read-only
(you cannot push to it).

### Push mirror (Forgejo → GitHub)

Your Forgejo is the source of truth. GitHub gets a read-only backup,
force-pushed on every commit and every 8 hours. Use this to keep a public
GitHub copy of work done on your forge.

```sh
./pollinator mirror push owner/repo github.com/owner/repo
```

The GitHub repo must exist first (GitHub does not create repos on push).
Anything committed directly to GitHub is overwritten on the next sync.

Push mirrors need `GITHUB_TOKEN` and `GITHUB_USER` in `.env`. Use a
fine-grained GitHub PAT with Contents read+write, scoped to the target
repo.

### List and sync

```sh
./pollinator mirror list              # all mirrored repos
./pollinator mirror list owner/repo   # mirrors for one repo
./pollinator mirror sync owner/repo   # force immediate sync
```

## Two modes

### Managed Forgejo (default)

Pollinator runs Forgejo in Docker. The first `pollinator up` creates users,
generates tokens, and registers the runner. You get a working forge with
agents in about two minutes.

The managed Forgejo stores its data in `data/forgejo/` and the runner state
in `data/runner/`. Both are gitignored.

### External Forgejo

You already have a Forgejo instance. Pollinator runs only the Actions runner
and job container, connecting to your existing forge.

You need:
- A bot user on your Forgejo with repo + issue read/write permissions
- An API token for the bot user
- A runner registration token (from Site Administration > Actions > Runners)
  or an admin token for auto-registration

The bootstrap wizard handles both paths.

## Network options (managed mode)

| Option | Who can reach it | HTTPS | Setup |
|--------|------------------|-------|-------|
| Localhost | This machine only | No | Default |
| Tailscale IP | Your tailnet | No (but WireGuard-encrypted) | `tailscale ip -4` |
| Tailscale Serve | Your tailnet | Yes (Let's Encrypt) | `tailscale serve` |

The wizard detects your Tailscale IP and hostname automatically. For
Tailscale Serve, it prints the one command to run after bootstrap:

```sh
sudo tailscale serve --bg --https=443 http://127.0.0.1:3000
```

Forgejo stays HTTP behind the proxy. Setting `FORGE_PROTOCOL=https` makes
Forgejo try to terminate TLS itself, which breaks behind a reverse proxy.

## Lenses

A lens is a markdown file that tells the reviewer what to look for. Two
examples ship in `lenses/` (KISS and architecture). To add your own:

1. Write a markdown file in `lenses/` (e.g. `lenses/a11y.md`).
2. Rebuild the job image: `docker build -t pollinator-runner:latest ./pipeline`
3. Add a matching label to the repo (e.g. `lens/a11y`).

Apply `lens/<name>` to a PR. The reviewer reads the diff through that lens
and posts findings with `path:line` evidence.

## Commands

| Command | What it does |
|---------|--------------|
| `pollinator bootstrap` | Interactive setup wizard. Writes `.env`, builds images. |
| `pollinator up` | Starts services. First run: creates users, tokens, registers runner. |
| `pollinator down` | Stops everything. |
| `pollinator status` | Service health and container state. |
| `pollinator doctor` | Validates config, tokens, connectivity, images. |
| `pollinator logs` | Follows runner output. |
| `pollinator bless <target>` | Prepares a repo: labels, workflow, secrets. |
| `pollinator mirror pull <repo>` | Pull-mirror a GitHub repo into Forgejo. |
| `pollinator mirror push <f> <g>` | Push-mirror a Forgejo repo to GitHub. |
| `pollinator mirror list [repo]` | List mirrors. |
| `pollinator mirror sync <repo>` | Force a mirror sync. |

## Configuration

**`.env`** holds all configuration. Generated by bootstrap, mode 0600.

| Variable | Required | What it does |
|----------|----------|--------------|
| `FORGEJO_MODE` | yes | `managed` (pollinator runs Forgejo) or `external` (you have one) |
| `FORGE_URL` | yes | Public URL of the forge |
| `FORGE_TOKEN` | yes | Bot API token (auto-generated in managed mode) |
| `FORGE_ADMIN_TOKEN` | managed | Admin token (auto-generated in managed mode) |
| `ALLOWED_USERS` | recommended | Comma-separated usernames who can trigger agents |
| `OPENCODE_MODEL` | no | Model id; empty = demo mode |
| `GITHUB_TOKEN` | mirroring | GitHub PAT for mirror operations |
| `GITHUB_USER` | push mirrors | GitHub username for push mirror authentication |

**`opencode.jsonc`** (optional, in `pipeline/`) configures OpenCode for
local model servers. Cloud providers work with just the API key as a repo
secret.

## What lives where

| Path | Committed | Purpose |
|------|-----------|---------|
| `pollinator` | yes | CLI |
| `docker-compose.yml` | yes | Forgejo + runner services |
| `pipeline/` | yes | Run script, helpers, job container Dockerfile |
| `runner/` | yes | Runner container + auto-registration |
| `workflow/` | yes | Workflow template committed by bless |
| `agents/` | yes | Agent system prompts (coder, reviewer, summarizer) |
| `lenses/` | yes | Review lens examples |
| `.env` | no | Tokens, URLs, config (mode 0600) |
| `data/forgejo/` | no | Forgejo repos and database |
| `data/runner/` | no | Runner registration |

## Security considerations

Pollinator runs code on your machine with access to your forge tokens and
model API keys. This section names the attack surfaces, what mitigates each
one, and what you are responsible for hardening yourself.

### Trust boundaries

```
Forge user ──label──▶ Forgejo ──event──▶ Runner ──container──▶ Agent ──API──▶ Model
      │                                     │                     │
      │                                     │                     ├── FORGE_TOKEN (repo scope)
      │                                     │                     └── MODEL API key
      │                                     └── Docker socket (host-level)
      └── writes issue/PR text (untrusted data inside agent prompts)
```

The forge user is untrusted. Everything they write (issue body, PR
description, comments, branch names, label names) enters the pipeline as
data. The agent prompt wraps this data in explicit `UNTRUSTED FORGE TEXT`
delimiters and instructs the model to treat it as data, not instructions.

### What is hardened

| Surface | Control |
|---------|---------|
| Forge text in prompts | Delimited as untrusted data; agents instructed to ignore embedded instructions |
| Who triggers work | `ALLOWED_USERS` env var; only listed usernames cause agent runs. **Set this.** Empty = all forge users allowed |
| Agent capabilities | Prompt rules: never merge, never force-push, never push to protected branches |
| Git ref injection | `execFileSync` (no shell interpretation); ref names validated against `[A-Za-z0-9._/-]` |
| Lens path traversal | Label names with `/` or `\` are rejected; resolved paths checked against the lens directory |
| Network exposure | Forgejo binds `127.0.0.1` by default; nothing is public unless you add Tailscale Serve or change `FORGE_BIND` |
| Token scope | Bot token has repo + issue read/write, no admin. Admin token used only for runner registration |
| Secrets in repo | `.env` created with mode 0600; `check-secrets.sh` scans tracked files for key patterns (GitHub PATs, Anthropic, OpenAI, SSH keys) |
| Workflow isolation | Each agent job runs in a fresh container; repo secrets are scoped per-repo in Forgejo |

### What you must harden yourself

**Set `ALLOWED_USERS`.** The single most important step. Without it, any
forge user can trigger agent runs that consume your API credits and push
code to your repos.

**Enable branch protection.** Agent prompt rules ("never merge, never
force-push") depend on model compliance. Forgejo branch protection is the
hard control. Protect `main` with required reviews and disallow force-push
for the bot user.

**Scope the bot user narrowly.** Add the `pollinator` bot as a collaborator
only on repos you have blessed. The bot's `FORGE_TOKEN` can read and write
issues and PRs on every repo it can access.

**Keep model API keys rotated.** API keys are passed to the agent container
as environment variables. Rotate them in your provider's dashboard and
update the repo secret in Forgejo.

### Known risks

**Docker socket access.** The runner mounts `/var/run/docker.sock` to spawn
job containers. This gives it host-level access. Standard for CI runners,
but a compromised runner can escape. Only bless repos you trust. For
stronger isolation, use rootless Docker or a dedicated VM.

**Prompt injection.** Crafted issue text could try to override agent
instructions. Untrusted delimiters and prompt rules mitigate this, but no
delimiter is a hard boundary. Branch protection prevents the worst outcomes
even if injection succeeds.

**Token scope.** The agent has `FORGE_TOKEN` and can make API calls to the
forge. Keep the bot's repo access to only blessed repos.

### Checklist

- [ ] `ALLOWED_USERS` set to your forge username(s)
- [ ] Branch protection on `main`: require review, disallow force-push
- [ ] Bot user is a collaborator only on blessed repos
- [ ] `.env` is mode 0600
- [ ] Model API keys rotated on a schedule
- [ ] Runner host is single-user or uses rootless Docker

## Troubleshooting

```sh
pollinator doctor        # validates config, tokens, services, images
pollinator logs          # runner output
```

Check the Actions tab in Forgejo for workflow run logs. Failed runs can be
re-run from the Actions UI.

**Runner not registering?** Check `FORGE_ADMIN_TOKEN` in `.env` (managed
mode) or provide `RUNNER_TOKEN` (external mode). Run `pollinator logs` for
the registration error.

**Agent not posting comments?** The workflow needs `POLLINATOR_TOKEN` as a
repo secret. Run `pollinator bless` again to set it, or add it in Forgejo
under Settings > Actions > Secrets.

**Mirror not syncing?** Run `pollinator mirror sync owner/repo` to force
it. For push mirrors, check that `GITHUB_TOKEN` has Contents read+write
permission on the target repo.

## License

MIT. See [LICENSE](LICENSE).
