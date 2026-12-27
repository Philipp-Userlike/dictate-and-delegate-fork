#!/bin/sh
# Runs test/layer in that desktop:  test/layer/linux/run.sh [output folder]
# DD_ONLY=insert,sound for only some of it, DD_KEYRING=1 with a keyring that is open.
set -e
here=$(cd "$(dirname "$0")/../../.." && pwd)
out=${1:-$here/build/layer}
mkdir -p "$out" && chmod 777 "$out"
docker image inspect dd-desktop-linux >/dev/null 2>&1 || docker build -t dd-desktop-linux "$here/test/layer/linux"
exec docker run --rm --shm-size 1g --cpus 4 --security-opt seccomp=unconfined -v "$here:/app/desktop:ro" -v "$out:/out" \
  -e LANG=C.UTF-8 -e DISPLAY=:9 -e DD_ONLY -e DD_KEYRING -e DD_REPORT=/out/report.jsonl dd-desktop-linux dbus-run-session -- sh -c '
    export XDG_RUNTIME_DIR=/tmp/run XDG_SESSION_TYPE=x11
    mkdir -m 700 -p $XDG_RUNTIME_DIR
    Xvfb :9 -screen 0 1280x800x24 >/dev/null 2>&1 & sleep 1
    openbox >/dev/null 2>&1 &
    pulseaudio --start --exit-idle-time=-1 2>/dev/null
    pactl load-module module-null-sink sink_name=speakers >/dev/null
    pactl set-default-sink speakers
    [ -z "$DD_KEYRING" ] || { printf "\n" | gnome-keyring-daemon --unlock --components=secrets >/dev/null; export XDG_CURRENT_DESKTOP=GNOME; }
    node_modules/electron/dist/electron test/layer --no-sandbox'
