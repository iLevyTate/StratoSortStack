#!/usr/bin/env bash
# A force push can displace the previous tip even in a full checkout.
set -euo pipefail

if [[ ! "$BASE" =~ ^[0-9a-f]{40}$ ]]; then
  echo "::error::Expected the full push base commit ID."
  exit 1
fi
# The privacy checker handles new branches relative to the default branch.
if [[ "$BASE" =~ ^0+$ ]]; then
  exit 0
fi

if ! git cat-file -e "$BASE^{commit}" 2>/dev/null; then
  if [[ "$GITHUB_SERVER_URL" != https://github.com || "$GITHUB_REPOSITORY" != iLevyTate/StratoSortStack ]]; then
    echo "::error::Cannot recover a missing base outside the public Stack repository."
    exit 1
  fi
  GIT_TERMINAL_PROMPT=0 git -c credential.helper= fetch --no-tags --no-recurse-submodules \
    --no-write-fetch-head https://github.com/iLevyTate/StratoSortStack.git "$BASE"
fi

# Require the actual old commit and its checker before selecting the push range.
[[ "$(git cat-file -t "$BASE")" == commit ]]
[[ "$(git cat-file -t "$BASE:.github/privacy.py")" == blob ]]
