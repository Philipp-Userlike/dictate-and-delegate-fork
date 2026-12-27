#!/bin/bash
# Installs the packages in <folder> on several distributions, starts the app from its menu entry's
# command, looks at its window, and removes it again:  test/packages/linux.sh <folder> [distribution …]
set -u
dir=$(realpath "$1"); shift
cd "$(dirname "$0")/../.."
[ $# -gt 0 ] || set -- ubuntu:22.04 ubuntu:24.04 debian:12 fedora:43 opensuse/tumbleweed
out=$PWD/build/packages; mkdir -p "$out"; chmod 777 "$out"
# A desktop system lets the sandbox's helper make its namespaces; a container only with these.
one() {
  local name=${1//[:\/]/-}
  docker run --rm --cap-add SYS_ADMIN --security-opt seccomp=unconfined --security-opt apparmor=unconfined --shm-size 512m --cpus 2 -v "$dir:/p:ro" -v "$PWD/test/packages:/t:ro" -v "$out:/out" "$1" bash /t/inside.sh "$name" >"$out/$name.log" 2>&1
  grep -E '^(OK|FAILED|STARTED)' "$out/$name.log" | sed "s|^|$name: |"
}
for d in "$@"; do one "$d" & done
wait
