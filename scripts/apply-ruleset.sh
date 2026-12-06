#!/usr/bin/env bash
# Applies the merge-gate ruleset and turns on auto-merge for the repo.
# Usage: scripts/apply-ruleset.sh <owner>/<repo>
# Needs: gh CLI authenticated as a repo admin.
set -euo pipefail
REPO="${1:?usage: $0 owner/repo}"
DIR="$(cd "$(dirname "$0")/.." && pwd)"
RULESET="$DIR/.github/rulesets/main-merge-gate.json"
NAME=$(jq -r .name "$RULESET")

echo "Enabling auto-merge on $REPO"
gh api -X PATCH "repos/$REPO" -F allow_auto_merge=true -F delete_branch_on_merge=true >/dev/null

EXISTING=$(gh api "repos/$REPO/rulesets" --jq ".[] | select(.name==\"$NAME\") | .id" || true)
if [ -n "$EXISTING" ]; then
  echo "Updating ruleset $EXISTING"
  gh api -X PUT "repos/$REPO/rulesets/$EXISTING" --input "$RULESET" >/dev/null
else
  echo "Creating ruleset"
  gh api -X POST "repos/$REPO/rulesets" --input "$RULESET" >/dev/null
fi

echo "Creating labels used by the decision table"
for L in "risk:low:0e8a16" "risk:moderate:fbca04" "risk:high:d93f0b" "patch:c5def5" "docs:bfdadc" "sn:block:000000"; do
  N="${L%:*}"; C="${L##*:}"
  gh label create "$N" --repo "$REPO" --color "$C" --force >/dev/null
done
echo "Done."
