#!/bin/sh
# Fail when a tracked or untracked file carries a secret-shaped string.
# Run from the repo root (CI does; you can too).
set -eu
cd "$(dirname "$0")/.."

pat='(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|gho_[A-Za-z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|B2_APP_KEY=[^[:space:]]+|sk-ant-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{20,})'

if git grep -nIE --untracked -e "$pat" -- \
  '.' \
  ':(exclude)scripts/check-secrets.sh' \
  ':(exclude)test' \
  ':(exclude)*.example' \
  ':(exclude).env'; then
  echo "check-secrets: secret-shaped string found in the files above" >&2
  exit 1
fi
echo "check-secrets: clean"
