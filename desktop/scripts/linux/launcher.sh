#!/bin/sh
# Starts Dictate & Delegate with what this Linux needs.
here=$(dirname "$(readlink -f "$0")")
export DD_LAUNCHER="$here/@BIN@"

# Chromium's sandbox needs either its helper with root's setuid bit (the deb and rpm have it) or a
# kernel that lets programs make namespaces. Ubuntu 24.04 and later don't: an AppImage or an
# unpacked folder could then not start at all. It runs without the sandbox there; the app's windows
# show only its own pages. The app's log says so.
if ! { [ -u "$here/chrome-sandbox" ] && [ "$(stat -c %u "$here/chrome-sandbox")" = 0 ]; } && ! unshare -Ur true 2>/dev/null; then
    set -- --no-sandbox "$@"
    export DD_NO_SANDBOX=1
fi

# On Wayland as an X11 program, where the desktop has XWayland (all the usual ones): only then can
# the small window be on top and stay where you put it.
if [ -n "$WAYLAND_DISPLAY" ] && [ -n "$DISPLAY" ] && [ -z "$DD_WAYLAND" ]; then
    set -- --ozone-platform=x11 "$@"
fi
exec "$here/@BIN@-app" "$@"
