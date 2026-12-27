'use strict';
// The app's entry in a Linux desktop's list of programs. The deb and the rpm bring it; an AppImage and
// an unpacked folder make it themselves at the start, for without it a sign-in link doesn't come back
// to the app, and on Wayland the desktop doesn't know who asks for a shortcut.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

/** The entry in the desktop's list of programs. */
function desktopFile({ name, exec, icon, scheme }) {
  return `[Desktop Entry]
Type=Application
Name=${name}
GenericName=Dictation
Comment=Talk instead of typing, in any program, and hand things to your own assistant
Exec=${exec} %U
Icon=${icon}
Terminal=false
Categories=Utility;Office;AudioVideo;
Keywords=dictation;voice;speech;transcribe;translate;assistant;
MimeType=x-scheme-handler/${scheme};
StartupWMClass=${name}
Actions=toggle;call;

[Desktop Action toggle]
Name=Start or stop a recording
Exec=${exec} --toggle

[Desktop Action call]
Name=Talk with your assistant
Exec=${exec} --call
`;
}

/** Writes it for this copy, if it isn't as it should be. exec: what starts the app. */
function keepEntry({ id, name, exec, icon, scheme, log = () => {}, home = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share') }) {
  const file = path.join(home, 'applications', id + '.desktop'), picture = path.join(home, 'icons', 'hicolor', '512x512', 'apps', id + '.png');
  try {
    // In an Exec line these are more than letters.
    const quoted = /^[\w@+=:,./-]+$/.test(exec) ? exec : `"${exec.replace(/(["`$\\])/g, '\\$1').replace(/\\/g, '\\\\')}"`;
    const text = desktopFile({ name, exec: quoted.replace(/%/g, '%%'), icon: id, scheme });
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return false;
    fs.mkdirSync(path.dirname(picture), { recursive: true });
    fs.copyFileSync(icon, picture);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    execFile('update-desktop-database', ['-q', path.dirname(file)], () => {});
    log('start: wrote the menu entry ' + file);
    return true;
  } catch (e) {
    log(`start: no menu entry (${e.message}); sign-in links may not come back to the app`);
    return false;
  }
}

module.exports = { desktopFile, keepEntry };
