#!/usr/bin/env bash
# Push the URL-ingestion branch and open its pull request.
#
# The commit is already made locally. This script only does the two
# steps that need GitHub credentials:
#
#   1. push the branch
#   2. open the pull request against main
#
# It refuses to run without credentials rather than failing partway
# through, and it verifies that the branch and the working tree are in
# the expected state first.
#
# Usage:
#   GH_TOKEN=<github-token> ./scripts/finish-url-ingestion-pr.sh
#
# A token with `repo` scope is enough for a private repository.

set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

BRANCH="test/cover-the-url-ingestion-path"
BASE="main"
PR_BODY=".puku-cli/scratch/pr-body-url-ingestion.md"

# ---------------------------------------------------------------------------
# The checks
# ---------------------------------------------------------------------------

if [ -z "${GH_TOKEN:-}" ] && [ -z "${GITHUB_TOKEN:-}" ]; then
  echo "NO CREDENTIALS | set GH_TOKEN to a GitHub token with repo scope" >&2
  echo "              | e.g. GH_TOKEN=ghp_... $0" >&2
  exit 1
fi

if ! gh auth status >/dev/null 2>&1; then
  echo "gh cannot authenticate | check that the token is valid" >&2
  exit 1
fi

CURRENT="$(git branch --show-current)"
if [ "$CURRENT" != "$BRANCH" ]; then
  echo "WRONG BRANCH | on $CURRENT, expected $BRANCH" >&2
  exit 1
fi

if [ -n "$(git status --porcelain)" ]; then
  echo "DIRTY TREE | commit or stash the changes first" >&2
  git status --short >&2
  exit 1
fi

if [ ! -f "$PR_BODY" ]; then
  echo "MISSING PR BODY | $PR_BODY is missing" >&2
  exit 1
fi

# The branch must be strictly ahead of the base — never behind it, or
# the pull request would silently drop commits.
BEHIND="$(git rev-list --count "$BASE"..HEAD 2>/dev/null || echo 0)"
AHEAD="$(git rev-list --count HEAD.."$BASE" 2>/dev/null || echo 0)"
if [ "$AHEAD" != "0" ]; then
  echo "DIVERGED | HEAD is $AHEAD commit(s) behind $BASE" >&2
  echo "          | rebase before opening the pull request" >&2
  exit 1
fi

echo "=== pushing $BRANCH ==="
git push -u origin "$BRANCH" || exit 1

# A pull request for this branch may already exist — reopening it is
# better than failing on a duplicate.
EXISTING="$(gh pr list --head "$BRANCH" --base "$BASE" --state open \
  --json number --jq '.[0].number' 2>/dev/null)"
if [ -n "$EXISTING" ] && [ "$EXISTING" != "null" ]; then
  echo "=== pull request #$EXISTING already exists ==="
  gh pr view "$EXISTING" --json url --jq .url
  exit 0
fi

echo "=== opening the pull request ==="
gh pr create \
  --base "$BASE" \
  --head "$BRANCH" \
  --title "test(security): cover the URL ingestion path" \
  --body-file "$PR_BODY"

echo
echo "=== done ==="
gh pr view --json url --jq .url
