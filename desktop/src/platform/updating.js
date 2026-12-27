'use strict';
// How a downloaded and checked version takes this one's place on Windows and Linux; which way
// depends on how the app came here. main/updater.js drives it. Each way keeps the version you have
// until the new one is there, waits for the app to quit, starts the app again whatever happened,
// and ends its log with a line that says why when it didn't work.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { shellQuote: q } = require('../core/updates');

const WAIT_S = 120;

/** Out of this app's life: goes on when it quits. */
function away(cmd, args, options = {}) {
  spawn(cmd, args, { detached: true, stdio: 'ignore', ...options }).unref();
}

// ------------------------------------------------------------------ Linux

/** Waits for pid to end, does steps (each may end with `fail "<why>"`), starts the app. */
function linuxScript({ pid, start, steps, log }) {
  return [
    '#!/bin/sh',
    '# Dictate & Delegate: puts another version in place once the app has quit, then starts it.',
    `exec >>${q(log)} 2>&1`,
    // An AppImage's own surroundings mustn't reach the new one.
    `start() { cd / && env -u APPDIR -u APPIMAGE -u ARGV0 -u OWD -u LD_LIBRARY_PATH -u DD_LAUNCHER setsid ${q(start)} </dev/null >/dev/null 2>&1 & }`,
    'fail() { echo "$1"; start; exit 1; }',
    'i=0',
    `while kill -0 ${Number(pid)} 2>/dev/null; do`,
    '  i=$((i+1))',
    `  [ "$i" -gt ${WAIT_S * 10} ] && { echo "the app was still running after ${WAIT_S} seconds"; exit 1; }`,
    '  sleep 0.1',
    'done',
    ...steps,
    'echo "installed"',
    'start',
    '',
  ].join('\n');
}

function linux({ packaged, program, folder }) {
  const sh = (opts) => {
    const script = path.join(opts.dir, 'install.sh');
    fs.writeFileSync(script, linuxScript({ pid: process.pid, start: program, ...opts }), { mode: 0o700 });
    return () => away('/bin/sh', [script]);
  };
  if (packaged === 'appimage')
    return {
      kind: 'appimage',
      target: program,
      replaces: true,
      async prepare({ file, dir, log }) {
        // Beside the old one first: taking its place is then one step that can't stop halfway.
        const next = path.join(path.dirname(program), `.${path.basename(program)}.new`);
        fs.copyFileSync(file, next);
        fs.chmodSync(next, 0o755);
        fs.rmSync(file, { force: true });
        return sh({ dir, log, steps: [`mv -f ${q(next)} ${q(program)} || fail "the AppImage couldn't be replaced"`] });
      },
    };
  if (packaged === 'deb' || packaged === 'rpm')
    return {
      kind: packaged,
      target: folder,
      replaces: false,
      /** The system's own package manager does it, while the app still runs: Linux asks for the password. */
      async prepare({ file, dir, exec, log }) {
        fs.chmodSync(dir, 0o755); // apt reads it as a user of its own.
        const has = async (cmd) => (await exec('sh', ['-c', `command -v ${cmd}`])).code === 0;
        if (!(await has('pkexec'))) throw new Error(`This Linux has no pkexec to ask for your password with. Install the package yourself: ${file}`);
        const ways =
          packaged === 'deb'
            ? [['apt-get', ['install', '-y', '--allow-downgrades', file]], ['dpkg', ['-i', file]]]
            : [['dnf', ['install', '-y', '--nogpgcheck', file]], ['zypper', ['--non-interactive', '--no-gpg-checks', 'install', '--allow-unsigned-rpm', '--oldpackage', file]], ['rpm', ['-U', '--oldpackage', file]]];
        for (const [cmd, args] of ways) {
          if (!(await has(cmd))) continue;
          const r = await exec('pkexec', [cmd, ...args]);
          if (r.code === 126 || r.code === 127) throw new Error("Linux didn't get your password; the update wasn't installed.");
          if (r.code !== 0) throw new Error(`${cmd} couldn't install the package: ${(r.stderr || r.stdout).trim().split('\n').pop()}`);
          return sh({ dir, log, steps: [] });
        }
        throw new Error(`No package manager found. Install the package yourself: ${file}`);
      },
    };
  return {
    kind: 'folder',
    target: folder,
    replaces: true,
    async prepare({ file, dir, exec, log }) {
      const next = folder + '.new', old = folder + '.before-update';
      fs.rmSync(next, { recursive: true, force: true });
      fs.mkdirSync(next);
      const x = await exec('tar', ['-xzf', file, '-C', next, '--strip-components=1']);
      if (x.code !== 0 || !fs.existsSync(path.join(next, path.basename(program)))) {
        fs.rmSync(next, { recursive: true, force: true });
        throw new Error("The download couldn't be unpacked; the update wasn't installed.");
      }
      return sh({ dir, log, steps: swapSteps(folder, next, old) });
    },
  };
}

const swapSteps = (folder, next, old) => [
  `rm -rf ${q(old)}`,
  `mv ${q(folder)} ${q(old)} || fail "the old version couldn't be moved aside"`,
  `mv ${q(next)} ${q(folder)} || { mv ${q(old)} ${q(folder)}; fail "the new version couldn't be moved in; the old one is back"; }`,
  `rm -rf ${q(old)}`,
];

// ------------------------------------------------------------------ Windows

/** A string for PowerShell, whatever it holds. */
const ps = (s) => "'" + String(s).replace(/'/g, "''") + "'";

function portableScript({ pid, folder, next, exe, log }) {
  const old = folder + '.before-update';
  return [
    '# Dictate & Delegate: puts another version in place once the app has quit, then starts it.',
    "$ErrorActionPreference = 'Stop'",
    `$log = ${ps(log)}; $folder = ${ps(folder)}; $next = ${ps(next)}; $old = ${ps(old)}`,
    'function Say($t) { Add-Content -LiteralPath $log -Value $t -Encoding UTF8 }',
    // Its helper processes hold files for a moment longer than the app itself.
    'function Move-It($from, $to) { for ($i = 0; ; $i++) { try { Move-Item -LiteralPath $from -Destination $to; return } catch { if ($i -ge 100) { throw }; Start-Sleep -Milliseconds 200 } } }',
    'try {',
    `  Wait-Process -Id ${Number(pid)} -Timeout ${WAIT_S} -ErrorAction SilentlyContinue`,
    '  if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force }',
    '  Move-It $folder $old',
    '  try { Move-It $next $folder } catch { Move-It $old $folder; throw }',
    '  Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction SilentlyContinue',
    "  Say 'installed'",
    '} catch { Say "the folder couldn\'t be replaced: $($_.Exception.Message)" }',
    `Start-Process -FilePath (Join-Path $folder ${ps(exe)})`,
    '',
  ].join('\r\n');
}

function windows({ installed, program, folder }) {
  if (installed)
    return {
      kind: 'windows-setup',
      target: folder,
      replaces: true,
      // The installer itself waits for the app to quit, keeps the old version until the new one is
      // there, and starts the app (scripts/windows/installer.nsi).
      prepare: async ({ file, log }) => () => away(file, ['/S', '/UPDATE', `/LOG=${log}`]),
    };
  return {
    kind: 'windows-portable',
    target: folder,
    replaces: true,
    async prepare({ file, dir, exec, log }) {
      const next = folder + '.new';
      fs.rmSync(next, { recursive: true, force: true });
      fs.mkdirSync(next);
      // Windows' own tar reads zips. The zip holds one folder with everything in it.
      const x = await exec(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', file, '-C', next, '--strip-components=1']);
      if (x.code !== 0 || !fs.existsSync(path.join(next, path.basename(program)))) {
        fs.rmSync(next, { recursive: true, force: true });
        throw new Error(`The download couldn't be unpacked (${x.stderr.trim() || 'the app is not in it'}); the update wasn't installed.`);
      }
      const script = path.join(dir, 'install.ps1');
      // With a byte order mark: Windows PowerShell reads it as UTF-8 only then.
      fs.writeFileSync(script, '\ufeff' + portableScript({ pid: process.pid, folder, next, exe: path.basename(program), log }));
      // PowerShell does nothing without a console, and a process that outlives this one gets none:
      // so it is started by `start`, which gives it one, minimized.
      return () => away('cmd.exe', ['/d /c start "" /min powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File install.ps1'], { windowsVerbatimArguments: true, windowsHide: true, cwd: dir });
    },
  };
}

module.exports = { linux, windows, linuxScript, portableScript };
