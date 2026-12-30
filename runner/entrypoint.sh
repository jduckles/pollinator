#!/bin/sh
set -eu

DATA="${RUNNER_DATA:-/data}"
mkdir -p "$DATA"
cd "$DATA"

# Auto-register on first start.
if [ ! -f "$DATA/.runner" ]; then
  INSTANCE="${FORGEJO_URL:-http://forgejo:3000}"

  if [ -z "${RUNNER_TOKEN:-}" ] && [ -n "${FORGEJO_ADMIN_TOKEN:-}" ]; then
    echo "requesting runner registration token from $INSTANCE..."
    for i in 1 2 3 4 5 6 7 8 9 10; do
      RUNNER_TOKEN=$(curl -sf -H "Authorization: Bearer $FORGEJO_ADMIN_TOKEN" \
        -X POST "$INSTANCE/api/v1/admin/runners/registration-token" 2>/dev/null \
        | jq -r '.token // empty' 2>/dev/null || true)
      [ -n "$RUNNER_TOKEN" ] && break
      echo "  waiting for Forgejo ($i/10)..."
      sleep 3
    done
  fi

  if [ -z "${RUNNER_TOKEN:-}" ]; then
    echo "cannot register: set RUNNER_TOKEN or FORGEJO_ADMIN_TOKEN in .env"
    exit 1
  fi

  forgejo-runner register \
    --instance "$INSTANCE" \
    --token "$RUNNER_TOKEN" \
    --name "${RUNNER_NAME:-pollinator}" \
    --labels "${RUNNER_LABELS:-pollinator:docker://pollinator-runner:latest}" \
    --no-interactive

  echo "runner registered with $INSTANCE"
fi

cat > "$DATA/config.yaml" <<'EOF'
runner:
  capacity: 1
  timeout: 30m

container:
  force_pull: false
  network: pollinator
  valid_volumes:
    - /app/**
EOF

exec forgejo-runner daemon --config "$DATA/config.yaml"
