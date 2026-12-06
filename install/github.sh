#!/usr/bin/env bash
# Creates the GitHub repo (if missing), pushes this folder, applies the ruleset + auto-merge + labels.
# Usage: install/github.sh [owner/repo]      (default luc289/patch-relay-merge-gate)
# Needs: gh CLI logged in (gh auth login) with rights to create repos.
set -euo pipefail
REPO="${1:-luc289/patch-relay-merge-gate}"
cd "$(dirname "$0")/.."

if ! gh repo view "$REPO" >/dev/null 2>&1; then
  echo "Creating $REPO (private)"
  gh repo create "$REPO" --private --description "PR merge gate approved in ServiceNow + DevOps CV prod change"
fi

[ -d .git ] || git init -q -b main
git remote get-url origin >/dev/null 2>&1 || git remote add origin "https://github.com/$REPO.git"
git push -u origin main

scripts/apply-ruleset.sh "$REPO"

cat <<EOF

Repo ready: https://github.com/$REPO
Remaining secrets for deploy-prod (from your existing DevOps CV GitHub tool):
  gh secret set SN_DEVOPS_INTEGRATION_TOKEN --repo $REPO     # tool record > Copy token
  gh secret set SN_ORCHESTRATION_TOOL_ID   --repo $REPO     # printed by install.mjs ("reusing tool ...")
EOF
