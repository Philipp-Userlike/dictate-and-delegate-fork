#!/bin/bash
# The update from an older Mac version and the way back, on made-up data:
#   scripts/upgrade.sh [tag]     without one from 1.2.0, else e.g. from mac-v1.1.1
# The old code comes out of git's history.
set -eu
cd "$(dirname "$0")/.."
old=$(mktemp -d)
trap 'rm -rf "$old"' EXIT
gone=$(git log --format=%H --diff-filter=D -1 -- ../macos/package.json)
[ -n "$gone" ] || { echo "1.2.0's code isn't in this copy's history" >&2; exit 1; }
git -C .. archive "${1:-$gone^}" macos scripts/fakes | tar x -C "$old"
# What drives the old version came with 1.2.0; it uses only what the versions before have too.
[ -z "${1:-}" ] || git -C .. archive "$gone^" macos/test/e2e/upgrade.e2e.js macos/test/support scripts/fakes | tar x -C "$old"
ln -s "$PWD/node_modules" "$old/macos/node_modules"
xvfb-run -a node scripts/upgrade.js "$old/macos"
