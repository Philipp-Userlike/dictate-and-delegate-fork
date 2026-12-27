'use strict';
// The Linux downloads: AppImage, deb, rpm and tar.gz, for x64 and arm64. All hold the same folder,
// started by its launcher (launcher.sh); a file in it says which one it came as (platform/linux.js).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const { desktopFile } = require('../../src/platform/desktop-entry');

const BIN = 'dictate-and-delegate';
/** The AppImage's first part, which mounts the rest: static, so no libfuse2 has to be there. Pinned. */
const RUNTIME = {
  release: '20251108',
  x64: ['runtime-x86_64', '2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d'],
  arm64: ['runtime-aarch64', '00cbdfcf917cc6c0ff6d3347d59e0ca1f7f45a6df1a428a0d6d8a78664d87444'],
};
/**
 * Libraries Electron is linked against, by the names each family has for them. libasound2t64 first:
 * where it is that, "libasound2" is also another package that says it is one, without all it needs.
 */
const DEB = 'libgtk-3-0 | libgtk-3-0t64, libnss3, libnspr4, libatk1.0-0 | libatk1.0-0t64, libatk-bridge2.0-0 | libatk-bridge2.0-0t64, libatspi2.0-0 | libatspi2.0-0t64, libcups2 | libcups2t64, libasound2t64 | libasound2, libgbm1, libxkbcommon0, libxcomposite1, libxdamage1, libxrandr2, libdbus-1-3, libudev1, xdg-utils';
const RPM = ['libgtk-3.so.0', 'libnss3.so', 'libnspr4.so', 'libatk-1.0.so.0', 'libatk-bridge-2.0.so.0', 'libatspi.so.0', 'libcups.so.2', 'libasound.so.2', 'libgbm.so.1', 'libxkbcommon.so.0', 'libXcomposite.so.1', 'libXdamage.so.1', 'libXrandr.so.2', 'libdbus-1.so.3', 'libudev.so.1'];

async function runtime(arch, cache) {
  const [name, sha] = RUNTIME[arch];
  const file = path.join(cache, `${name}-${RUNTIME.release}`);
  const right = () => fs.existsSync(file) && crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') === sha;
  if (!right()) {
    const r = await fetch(`https://github.com/AppImage/type2-runtime/releases/download/${RUNTIME.release}/${name}`);
    if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
    fs.mkdirSync(cache, { recursive: true });
    fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
    if (!right()) throw new Error(`${name} isn't the one that was checked`);
  }
  return file;
}

async function linux({ arch, common, ROOT, NAME, VERSION, SCHEME, BETA, file, outDir, only, run, tools, fewerLocales }) {
  const { packager } = require('@electron/packager');
  const bin = BIN + (BETA ? '-beta' : ''), id = 'app.driftdictation' + (BETA ? '.beta' : '');
  const [made] = await packager({ ...common, platform: 'linux', executableName: bin + '-app', asar: true });
  fewerLocales(made);
  const folder = path.join(path.dirname(made), bin);
  fs.rmSync(folder, { recursive: true, force: true });
  fs.renameSync(made, folder);
  fs.writeFileSync(path.join(folder, bin), fs.readFileSync(path.join(__dirname, 'launcher.sh'), 'utf8').replace(/@BIN@/g, bin), { mode: 0o755 });
  execFileSync('chmod', ['-R', 'u=rwX,go=rX', folder]); // It comes from a folder of our own only.
  const icon = path.join(ROOT, 'build', 'icon-linux.png');
  fs.copyFileSync(icon, path.join(folder, 'icon.png'));
  // How it came, read by the app: it updates itself accordingly.
  const as = (type) => fs.writeFileSync(path.join(folder, 'resources', 'package-type'), type + '\n');
  const work = path.join(ROOT, 'build', 'linux');
  const fresh = (name) => {
    const dir = path.join(work, name);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };
  const cp = (from, to) => (fs.mkdirSync(path.dirname(to), { recursive: true }), execFileSync('cp', ['-al', from, to])); // Links: the folder is 250 MB.

  if (only.includes('tar')) {
    as('folder');
    run('tar', ['-C', path.dirname(folder), '--owner=0', '--group=0', '-czf', path.join(outDir, file + '.tar.gz'), bin]);
    console.log('built', file + '.tar.gz');
  }

  if (only.includes('appimage')) {
    as('folder'); // The environment says it's an AppImage.
    const dir = fresh('AppDir');
    cp(folder + '/.', dir);
    fs.symlinkSync(bin, path.join(dir, 'AppRun'));
    fs.writeFileSync(path.join(dir, id + '.desktop'), desktopFile({ name: NAME, exec: bin, icon: bin, scheme: SCHEME }) + `X-AppImage-Version=${VERSION}\n`);
    fs.copyFileSync(icon, path.join(dir, bin + '.png'));
    fs.symlinkSync(bin + '.png', path.join(dir, '.DirIcon'));
    const rt = await runtime(arch, path.join(ROOT, 'build', 'cache'));
    const out = file + '.AppImage';
    tools({ '/app': dir, '/rt': path.dirname(rt), '/out': outDir }, 'cd /tmp; mksquashfs /app s -root-owned -noappend -comp zstd -Xcompression-level 19 -quiet -no-progress; cat "/rt/$1" s > "/out/$2"; chmod 755 "/out/$2"; chown $(stat -c %u:%g /out) "/out/$2"', path.basename(rt), out);
    console.log('built', out);
  }

  if (!only.includes('deb') && !only.includes('rpm')) return;
  const root = fresh('root');
  const tree = () => {
    fs.rmSync(root, { recursive: true, force: true });
    cp(folder, path.join(root, 'opt', bin));
    const put = (at, text) => (fs.mkdirSync(path.dirname(path.join(root, at)), { recursive: true }), fs.writeFileSync(path.join(root, at), text));
    fs.mkdirSync(path.join(root, 'usr', 'bin'), { recursive: true });
    fs.symlinkSync(`/opt/${bin}/${bin}`, path.join(root, 'usr', 'bin', bin));
    put(`usr/share/applications/${id}.desktop`, desktopFile({ name: NAME, exec: `/opt/${bin}/${bin}`, icon: bin, scheme: SCHEME }));
    fs.mkdirSync(path.join(root, 'usr/share/icons/hicolor/512x512/apps'), { recursive: true });
    fs.copyFileSync(icon, path.join(root, `usr/share/icons/hicolor/512x512/apps/${bin}.png`));
    put(`usr/share/doc/${bin}/copyright`, fs.readFileSync(path.join(ROOT, '..', 'LICENSE'), 'utf8'));
  };
  // Chromium's sandbox: where the kernel lets no ordinary program make a namespace (Ubuntu 24.04 and
  // later), its helper has to belong to root with the setuid bit, as Chrome's own packages have it.
  const refresh = 'update-desktop-database -q /usr/share/applications 2>/dev/null || true\ngtk-update-icon-cache -q -t -f /usr/share/icons/hicolor 2>/dev/null || true\n';
  const summary = 'Talk instead of typing, in any program', home = 'https://github.com/Philipp258/dictate-and-delegate';
  const about = ['Record what you say, get it as text at the cursor, translate it, or hand', 'it to your own assistant. With your own keys, without a server.'];

  if (only.includes('deb')) {
    as('deb');
    tree();
    const kb = Number(run('du', ['-sk', '--apparent-size', path.join(root, 'opt')]).split('\t')[0]);
    const control = path.join(root, 'DEBIAN');
    fs.mkdirSync(control);
    fs.writeFileSync(path.join(control, 'control'), `Package: ${bin}\nVersion: ${VERSION}\nArchitecture: ${arch === 'x64' ? 'amd64' : 'arm64'}\nMaintainer: Philipp258 <16789882+Philipp258@users.noreply.github.com>\nInstalled-Size: ${kb}\nDepends: ${DEB}\nRecommends: libsecret-1-0, libnotify4\nSection: utils\nPriority: optional\nHomepage: ${home}\nDescription: ${summary}\n ${about.join('\n ')}\n`);
    fs.writeFileSync(path.join(control, 'postinst'), `#!/bin/sh\nset -e\nchmod 4755 /opt/${bin}/chrome-sandbox\n${refresh}`, { mode: 0o755 });
    fs.writeFileSync(path.join(control, 'postrm'), `#!/bin/sh\nset -e\n${refresh}`, { mode: 0o755 });
    tools({ '/root-tree': root, '/out': outDir }, 'dpkg-deb --root-owner-group -Zxz --build /root-tree "/out/$1" >/dev/null; chown $(stat -c %u:%g /out) "/out/$1"', file + '.deb');
    console.log('built', file + '.deb');
  }

  if (only.includes('rpm')) {
    as('rpm');
    tree();
    const spec = fresh('spec');
    fs.writeFileSync(
      path.join(spec, 'app.spec'),
      `Name: ${bin}
Version: ${VERSION}
Release: 1
Summary: ${summary}
License: MIT
URL: ${home}
AutoReqProv: no
${RPM.map((l) => `Requires: ${l}()(64bit)`).join('\n')}
Requires: xdg-utils
%global __os_install_post %{nil}
%global debug_package %{nil}
%global _build_id_links none
%global _binary_payload w12.zstdio
%description
${about.join('\n')}
%install
cp -a /root-tree/. %{buildroot}/
%files
%defattr(-,root,root,-)
/opt/${bin}
%attr(4755,root,root) /opt/${bin}/chrome-sandbox
/usr/bin/${bin}
/usr/share/applications/${id}.desktop
/usr/share/icons/hicolor/512x512/apps/${bin}.png
/usr/share/doc/${bin}
%post
${refresh}%postun
${refresh}`,
    );
    tools({ '/root-tree': root, '/spec': spec, '/out': outDir }, 'rpmbuild -bb --quiet --target "$1" --define "_topdir /tmp/rpm" /spec/app.spec; mv /tmp/rpm/RPMS/*/*.rpm "/out/$2"; chown $(stat -c %u:%g /out) "/out/$2"', arch === 'x64' ? 'x86_64' : 'aarch64', file + '.rpm');
    console.log('built', file + '.rpm');
  }
  fs.rmSync(work, { recursive: true, force: true });
}

module.exports = { linux, desktopFile };
