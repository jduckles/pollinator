#!/bin/sh
# demo driver: echo the prompt back as a comment. No LLM, no keys.
# Proves the loop wiring: forge webhook → queue → worker → comment.
echo "pollinator demo driver"
echo "role:    ${ROLE:-?}"
echo "repo:    ${REPO:-?}"
echo "forge:   ${FORGE_URL:-?}"
echo "dry_run: ${DRY_RUN:-?}"
echo "--- prompt ($PROMPT_FILE), first 2000 bytes ---"
head -c 2000 "${PROMPT_FILE:-/nonexistent}" 2>/dev/null || echo "(no prompt file)"
exit 0
