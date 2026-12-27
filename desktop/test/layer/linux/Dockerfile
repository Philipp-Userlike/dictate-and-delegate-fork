# A small desktop to run test/layer in: window manager, sound server, browsers, terminals.
FROM debian:13
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
  xvfb xauth openbox xdotool xterm gnome-terminal chromium firefox-esr pulseaudio pulseaudio-utils \
  dbus dbus-x11 gnome-keyring libsecret-1-0 libnotify4 libnss3 libasound2t64 libgbm1 libgtk-3-0t64 \
  libxss1 libxtst6 fonts-noto-core fonts-noto-cjk fonts-noto-color-emoji ca-certificates \
  nodejs sway wl-clipboard foot procps xdg-utils python3-gi
RUN DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends imagemagick python3 && useradd -m tester
USER tester
WORKDIR /app/desktop
