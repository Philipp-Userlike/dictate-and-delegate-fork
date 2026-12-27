#!/bin/sh
# Tries this commit on one of GitHub's machines and fetches what came out:
#   scripts/ci/run.sh <owner/repository> <runner> [layer|app] [only] [releases]
# The commit is pushed to that repository, so it is a private one, or the public one after a release.
set -e
repo=$1 runner=$2 part=${3:-layer} only=$4 releases=$5
cd "$(dirname "$0")/../.."
git push -qf "https://github.com/$repo" HEAD:refs/heads/main
before=$(gh run list -R "$repo" -L1 --json databaseId --jq '.[0].databaseId // 0')
gh workflow run desktop-machines.yml -R "$repo" -f runner="$runner" -f part="$part" -f only="$only" -f release="$releases" -f times="${DD_TIMES:-1}" >/dev/null
for i in 1 2 3 4 5 6 7 8 9 10; do
  sleep 2
  id=$(gh run list -R "$repo" -L5 --json databaseId,displayTitle --jq "[.[]|select(.databaseId>$before and (.displayTitle|startswith(\"$part on $runner\")))][0].databaseId // empty")
  [ -n "$id" ] && break
done
echo "run $id"
gh run watch "$id" -R "$repo" --interval 10 >/dev/null 2>&1 || true
out=build/ci/$runner-$part-$id
mkdir -p "$out" && { gh run download "$id" -R "$repo" -n out -D "$out" 2>/dev/null || gh run download "$id" -R "$repo" -n again -D "$out"; } || gh run view "$id" -R "$repo" --log-failed | tail -40
gh run view "$id" -R "$repo" --json jobs --jq '.jobs[]|"\(.conclusion): \(.startedAt) to \(.completedAt)"'
echo "$out"
