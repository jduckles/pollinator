#!/bin/sh
# pollinator pipeline entrypoint: receiver and worker run as one unit.
# The pipeline is half-up if either process dies: exit so compose restarts it.
set -eu

# Agents commit as themselves; give the container a git identity.
git config --system user.name "${GIT_AUTHOR_NAME:-pollinator}" 2>/dev/null || true
git config --system user.email "${GIT_AUTHOR_EMAIL:-pollinator@localhost}" 2>/dev/null || true

node /app/receiver.mjs &
receiver=$!

node /app/worker.mjs &
worker=$!

term() {
  kill "$receiver" "$worker" 2>/dev/null || true
}
trap term TERM INT

while kill -0 "$receiver" 2>/dev/null && kill -0 "$worker" 2>/dev/null; do
  sleep 1
done

term
exit 1
