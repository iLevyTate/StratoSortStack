#!/usr/bin/env bash
# Exercise the real Git operations with a disposable, local-only remote.
set -euo pipefail
helper="$PWD/.github/ensure-privacy-base.sh"
cd "$(mktemp -d "$RUNNER_TEMP/privacy-test.XXXXXXXX")"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_ALLOW_PROTOCOL=file
export GITHUB_SERVER_URL=https://github.com GITHUB_REPOSITORY=iLevyTate/StratoSortStack

git init -q source
git -C source -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm empty --allow-empty
mkdir source/.github
echo 'pass' > source/.github/privacy.py
git -C source add .github/privacy.py
git -C source -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm fixture
export BASE
BASE=$(git -C source rev-parse HEAD)
git init -q checkout
cd checkout

reject() {
  if bash "$helper" >/dev/null 2>&1; then
    echo "Expected the privacy gate to reject this base."
    exit 1
  fi
}

BASE=0000000000000000000000000000000000000000 bash "$helper"
BASE=main reject
BASE="$BASE..HEAD" reject
reject  # Missing base and remote unavailable.
git config url."../source".insteadOf https://github.com/iLevyTate/StratoSortStack.git
GITHUB_REPOSITORY=example/fork reject
bash "$helper"
git cat-file -e "$BASE:.github/privacy.py"
BASE=$(git rev-parse "$BASE^") reject  # A prior commit without the checker.
git config --unset url."../source".insteadOf
bash "$helper"  # A present commit needs no network.
