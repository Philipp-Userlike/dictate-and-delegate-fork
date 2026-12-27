#!/bin/bash
# Inside a fresh container, as root: see linux.sh.
name=$1
x64=$(uname -m | sed 's/x86_64/x64/;s/aarch64/arm64/')
file() { ls /p/*-linux-$x64.$1 2>/dev/null | head -1; }
export DEBIAN_FRONTEND=noninteractive
said() { [ "$1" = 0 ] && echo "OK $2" || echo "FAILED $2"; }
start() { # what it is, the command
  local what=$1; shift
  su tester -c "cd; export XDG_SESSION_TYPE=x11 LANG=C.UTF-8 DD_E2E=/t/started.js DD_USER_DATA=\$(mktemp -d) DD_PICTURE=/out/$name-$what.png DD_TRACE=/out/$name-$what.trace; timeout 60 dbus-run-session -- xvfb-run -a -s '-screen 0 1280x800x24' $*" >/tmp/out 2>&1
  local r=$?
  grep -a '^STARTED' /tmp/out; [ $r = 0 ] || tail -15 /tmp/out
  said $r "$what starts"
}
if command -v apt-get >/dev/null; then
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends xvfb xauth dbus fonts-dejavu-core >/dev/null 2>&1
  apt-get install -y -qq --no-install-recommends "$(file deb)"; said $? 'deb installs'
  kind=deb; remove='apt-get remove -y -qq dictate-and-delegate'
elif command -v zypper >/dev/null; then
  zypper -q -n in --force-resolution xorg-x11-server-Xvfb xauth dbus-1 dbus-1-daemon dbus-1-tools shadow util-linux dejavu-fonts >/dev/null 2>&1
  zypper -q -n --no-gpg-checks in --allow-unsigned-rpm "$(file rpm)"; said $? 'rpm installs'
  kind=rpm; remove='zypper -q -n rm dictate-and-delegate'
else
  dnf install -y -q xorg-x11-server-Xvfb xorg-x11-xauth dbus-daemon util-linux procps-ng dejavu-sans-fonts >/dev/null 2>&1
  dnf install -y -q --nogpgcheck "$(file rpm)"; said $? 'rpm installs'
  kind=rpm; remove='dnf remove -y -q dictate-and-delegate'
fi
useradd -m tester 2>/dev/null
command -v xvfb-run >/dev/null || { printf '#!/bin/sh\nshift 3\nXvfb :7 -screen 0 1280x800x24 >/dev/null 2>&1 & p=$!; sleep 1; DISPLAY=:7 "$@"; r=$?; kill $p; exit $r\n' >/usr/local/bin/xvfb-run; chmod 755 /usr/local/bin/xvfb-run; }
start $kind dictate-and-delegate
grep -h '^Exec\|^StartupWMClass\|^MimeType' /usr/share/applications/app.driftdictation.desktop
install -d -o tester /home/tester/t
su tester -c "tar xzf '$(file tar.gz)' -C ~/t && cp '$(file AppImage)' ~/t/app.AppImage && chmod +x ~/t/app.AppImage"
start tar "\$(ls -d ~/t/*/)dictate-and-delegate"
start appimage "env APPIMAGE_EXTRACT_AND_RUN=1 ~/t/app.AppImage"
# Last: its libraries go with it, which every desktop has.
$remove; said $? "$kind is removed"; ls -d /opt/*ictate* /usr/share/applications/app.drift* /usr/bin/dictate* 2>/dev/null && echo "FAILED something stays"
