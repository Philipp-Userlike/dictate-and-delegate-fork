'use strict';
// The packages on a real machine, as somebody would use them: install, start, the app's own runs in
// the installed app, pictures of the screen, an update and the way back, uninstall.
// Packages: DD_PACKAGES=<folder with one folder per version>, or DD_RELEASES="<tag> <tag>" from the
// private repository this runs in. One JSON line per step in DD_REPORT; pictures beside it.
// Needs nothing installed but Node: the tests take their modules from the app (test/packages/inside.js).

const { execFileSync, spawn, spawnSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const WIN = process.platform === 'win32', MAC = process.platform === 'darwin', ARCH = process.arch;
const ROOT = path.join(__dirname, '..', '..');
const REPORT = path.resolve(process.env.DD_REPORT || 'app-report.jsonl'), OUT = path.dirname(REPORT);
const ONLY = (process.env.DD_ONLY || '').split(',').filter(Boolean);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-app-'));
const screen = require('../../test/packages/screen');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(REPORT, '');

let bad = 0;
const say = (o) => {
  fs.appendFileSync(REPORT, JSON.stringify(o) + '\n');
  console.log(JSON.stringify(o));
};
async function step(name, fn) {
  if (ONLY.length && !ONLY.some((o) => name.startsWith(o))) return;
  const since = Date.now();
  try {
    say({ step: name, ok: true, ...((await fn()) || {}), ms: Date.now() - since });
  } catch (e) {
    bad++;
    screen(path.join(OUT, 'failed-' + name.replace(/\W+/g, '-') + '.png'));
    say({ step: name, ok: false, error: String(e.message || e).slice(0, 1500), ms: Date.now() - since });
  }
}
async function until(fn, ms, what) {
  for (const end = Date.now() + ms; ; await sleep(250)) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('waited for ' + what);
  }
}

// ------------------------------------------------------------------ the packages

const packages = path.resolve(process.env.DD_PACKAGES || path.join(tmp, 'packages'));
const mine = `-${WIN ? 'windows' : MAC ? 'mac' : 'linux'}-${ARCH}`;
if (!process.env.DD_PACKAGES)
  for (const tag of process.env.DD_RELEASES.split(/\s+/)) {
    const dir = path.join(packages, tag.replace(/^[^\d]*/, ''));
    execFileSync('gh', ['release', 'download', tag, '-R', process.env.GITHUB_REPOSITORY, '-D', dir, '-p', `*${mine}*`, '-p', 'SHA256SUMS*'], { stdio: 'inherit' });
  }
const versions = fs.readdirSync(packages).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
const file = (v, end) => path.join(packages, v, fs.readdirSync(path.join(packages, v)).find((f) => f.includes(mine) && f.endsWith(end)) || 'missing-' + end);

/** GitHub's list of releases, and its files, from here: for the updates. */
const server = http.createServer((q, r) => {
  const at = `http://127.0.0.1:${server.address().port}`;
  if (/\/releases(\?|$)/.test(q.url))
    return r.setHeader('content-type', 'application/json') && r.end(
      JSON.stringify(versions.map((v) => ({ tag_name: 'mac-v' + v, draft: false, prerelease: false, body: `Version ${v}`, html_url: at, assets: fs.readdirSync(path.join(packages, v)).map((name) => ({ name, size: fs.statSync(path.join(packages, v, name)).size, browser_download_url: `${at}/${v}/${name}` })) })).reverse()),
    );
  const f = path.join(packages, decodeURIComponent(q.url));
  if (!fs.existsSync(f)) return r.writeHead(404) && r.end();
  r.setHeader('content-length', fs.statSync(f).size);
  return fs.createReadStream(f).pipe(r);
});

// ------------------------------------------------------------------ where it is, and running it

const exeIn = (dir) => (WIN ? path.join(dir, 'Dictate and Delegate.exe') : MAC ? path.join(dir, 'Contents', 'MacOS', fs.readdirSync(path.join(dir, 'Contents', 'MacOS'))[0]) : path.join(dir, 'dictate-and-delegate'));
const place = WIN ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Dictate and Delegate') : MAC ? '/Applications/Dictate & Delegate.app' : path.join(tmp, 'dictate-and-delegate');

function killAll() {
  if (WIN) spawnSync('taskkill', ['/IM', 'Dictate and Delegate.exe', '/F', '/T']);
  else spawnSync('pkill', ['-KILL', '-f', MAC ? 'Dictate & Delegate.app/Contents' : 'dictate-and-delegate-app']);
}

const wav = path.join(tmp, 'mic.wav');
execFileSync(WIN ? 'python' : 'python3', [path.join(ROOT, 'scripts', 'make-test-wav.py'), wav, '6', 'dictation']);

/** Runs a test file inside the installed app; resolves with what it printed. */
function inApp(dir, test, env = {}, ms = 120_000) {
  return new Promise((resolve, reject) => {
    const trace = path.join(tmp, 'trace-' + Date.now()), data = env.DD_USER_DATA || fs.mkdtempSync(path.join(tmp, 'data-'));
    // On a Mac the sandbox can't read the file that plays the microphone.
    const p = spawn(exeIn(dir), MAC ? ['--no-sandbox'] : [], { env: { ...process.env, DD_E2E: path.join(ROOT, 'test', 'packages', 'inside.js'), DD_TEST: path.join(ROOT, test), DD_USER_DATA: data, DD_FAKE_MIC: wav, DD_TRACE: trace, DD_OUT: OUT, ...env } });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    const timer = setTimeout(() => (p.kill('SIGKILL'), killAll()), ms);
    p.on('exit', (code) => {
      clearTimeout(timer);
      const traced = fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8') : '';
      fs.appendFileSync(path.join(OUT, path.basename(test) + '.txt'), `${out}\n---- trace\n${traced}\n`);
      if (/E2E .*: OK/.test(out + traced) || (env.DD_STATE && code === 0)) return resolve(out + traced);
      reject(new Error(`exit ${code}: ` + (traced + out).split('\n').filter((l) => /E2E FAILED|Error|could not/i.test(l)).join(' | ').slice(0, 1200) + ' … ' + out.slice(-300)));
    });
    p.on('error', reject);
  });
}

async function install(v) {
  killAll();
  if (WIN) {
    const r = spawnSync(file(v, 'setup.exe'), ['/S'], { timeout: 240_000 });
    if (r.status !== 0) throw new Error('the installer ended with ' + r.status);
  } else if (MAC) {
    fs.rmSync(place, { recursive: true, force: true });
    const dmg = fs.existsSync(file(v, '.dmg'));
    if (dmg) {
      const at = path.join(tmp, 'dmg-' + v);
      execFileSync('hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', at, file(v, '.dmg')]);
      execFileSync('ditto', [path.join(at, 'Dictate & Delegate.app'), place]);
      execFileSync('hdiutil', ['detach', '-force', at]);
    } else execFileSync('ditto', ['-x', '-k', file(v, '.zip'), '/Applications']);
    execFileSync('codesign', ['--verify', '--deep', '--strict', place]);
  } else {
    fs.rmSync(place, { recursive: true, force: true });
    execFileSync('tar', ['xzf', file(v, '.tar.gz'), '-C', tmp]);
  }
  exeIn(place) && fs.accessSync(exeIn(place));
  return { version: v };
}

/** Which version is in place, asked of its files. */
function inPlace(dir = place) {
  if (MAC) return execFileSync('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', path.join(dir, 'Contents', 'Info.plist')]).toString().trim();
  if (WIN) return execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Item '${exeIn(dir)}').VersionInfo.ProductVersion`]).toString().trim();
  return '';
}

async function update(dir, to, { back = false, data }) {
  const state = path.join(tmp, 'state-' + Date.now());
  const env = { DD_GITHUB_API: `http://127.0.0.1:${server.address().port}`, DD_TO: to, DD_STATE: state, DD_USER_DATA: data, ...(back ? { DD_BACK: '1' } : {}) };
  await inApp(dir, 'test/packages/update.e2e.js', env);
  const lines = () => (fs.existsSync(state) ? fs.readFileSync(state, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  if (MAC) {
    // `open` starts it without this environment: as a normal start.
    await until(() => { try { return inPlace(dir) === to } catch { return false } }, 90_000, `${to} in place; there is ${inPlace(dir)}`);
    await until(() => spawnSync('pgrep', ['-f', 'Dictate & Delegate.app/Contents/MacOS']).status === 0, 20_000, 'it to start again');
    await sleep(6000);
    screen(path.join(OUT, `after-update-${to}.png`));
    killAll();
    execFileSync('codesign', ['--verify', '--deep', '--strict', dir]);
  } else
    await until(() => lines().length > 1, 90_000, `${to} to start; so far ${JSON.stringify(lines())}`).catch((e) => {
      const logs = fs.readdirSync(os.tmpdir()).filter((d) => d.startsWith('dd-update-')).map((d) => `${d}: ${fs.readdirSync(path.join(os.tmpdir(), d))} ${fs.existsSync(path.join(os.tmpdir(), d, 'install.log')) ? fs.readFileSync(path.join(os.tmpdir(), d, 'install.log'), 'utf8') : ''}`);
      throw new Error(`${e.message}; ${logs.join(' | ')}; beside it: ${fs.readdirSync(path.dirname(dir))}`);
    });
  const last = lines().pop();
  if (last.arrived === false) throw new Error(JSON.stringify(last));
  if (WIN && inPlace(dir) !== to) throw new Error(`${inPlace(dir)} is in place instead of ${to}`);
  await sleep(1500);
  return { to, said: last };
}

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const [first, second] = versions.slice(-2).length > 1 ? versions.slice(-2) : [versions[0]];
  say({ system: `${os.version()} ${os.release()}`, arch: ARCH, versions });

  if (MAC && versions.length > 2)
    // The version that is out, updating itself to the new one: the way his Mac goes.
    await step(`update from ${versions[0]}`, async () => {
      const data = fs.mkdtempSync(path.join(tmp, 'data-'));
      fs.writeFileSync(path.join(data, 'telemetry.json'), JSON.stringify({ version: versions[0] })); // As its normal start writes it.
      await install(versions[0]);
      const there = await update(place, second, { data });
      const back = await update(place, versions[0], { data, back: true });
      return { there, back };
    });

  await step('install', () => install(first));
  await step('first start', async () => {
    // As a person starts it, with nothing there before.
    const data = WIN ? path.join(process.env.APPDATA, 'Dictate & Delegate') : MAC ? path.join(os.homedir(), 'Library', 'Application Support', 'Dictate & Delegate') : path.join(os.homedir(), '.config', 'Dictate & Delegate');
    if (WIN) execFileSync('powershell', ['-NoProfile', '-Command', `Start-Process ([Environment]::GetFolderPath('StartMenu') + '\\Programs\\Dictate and Delegate.lnk')`]);
    else if (MAC) execFileSync('open', [place]);
    else spawn(exeIn(place), [], { detached: true, stdio: 'ignore' }).unref();
    await until(() => fs.existsSync(path.join(data, 'telemetry.json')), 30_000, 'its data folder');
    await sleep(5000);
    screen(path.join(OUT, 'first-start.png'));
    // Started again: the one that runs answers.
    spawn(exeIn(place), ['--toggle'], { detached: true, stdio: 'ignore' }).unref();
    await sleep(3000);
    screen(path.join(OUT, 'started-again.png'));
    const files = fs.readdirSync(data);
    killAll();
    await sleep(1000);
    return { files: files.filter((f) => !/Cache|Storage|Network|Crash|^\w+ State|blob|Dictionaries/.test(f)) };
  });
  await step('started', async () => JSON.parse(/STARTED (\{.*\})/.exec(await inApp(place, 'test/packages/started.js'))[1]));
  await step('screens light', async () => void (await inApp(place, 'test/packages/screens.e2e.js')));
  await step('screens dark', async () => {
    const dark = path.join(OUT, 'dark');
    fs.mkdirSync(dark, { recursive: true });
    await inApp(place, 'test/packages/screens.e2e.js', { DD_UI_MODE: 'dark', DD_OUT: dark });
  });
  for (const t of ['flows', 'talk']) await step(t, async () => void (await inApp(place, `test/e2e/${t}.e2e.js`)));
  if (second) {
    const data = fs.mkdtempSync(path.join(tmp, 'data-'));
    await step('update', () => update(place, second, { data }));
    await step('go back', () => update(place, first, { back: true, data }));
  }
  if (WIN) {
    await step('portable', async () => {
      const at = path.join(tmp, 'portable'), data = fs.mkdtempSync(path.join(tmp, 'data-'));
      fs.mkdirSync(at);
      execFileSync('C:\\Windows\\System32\\tar.exe', ['-xf', file(first, 'portable.zip'), '-C', at]);
      const dir = path.join(at, fs.readdirSync(at)[0]);
      const started = /STARTED (\{.*\})/.exec(await inApp(dir, 'test/packages/started.js'));
      return { started: JSON.parse(started[1]).update, ...(second ? await update(dir, second, { data }) : {}) };
    });
    await step('uninstall', async () => {
      killAll();
      await sleep(1000);
      const r = spawnSync(path.join(place, 'Uninstall.exe'), ['/S'], { timeout: 60_000 }); // It goes on as a copy of itself.
      await until(() => !fs.existsSync(place), 40_000, 'the folder to be gone').catch(() => {});
      const left = fs.existsSync(place) ? fs.readdirSync(place).filter((f) => f !== 'Uninstall.exe') : [];
      const reg = (k) => spawnSync('reg', ['query', k]).status === 0;
      const v = { code: r.status, left, entry: reg('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\app.driftdictation'), scheme: reg('HKCU\\Software\\Classes\\dictate-delegate'), menu: fs.existsSync(path.join(process.env.APPDATA, 'Microsoft\\Windows\\Start Menu\\Programs\\Dictate and Delegate.lnk')), dataKept: fs.existsSync(path.join(process.env.APPDATA, 'Dictate & Delegate')) };
      if (left.length || v.entry || v.scheme || v.menu || !v.dataKept) throw new Error(JSON.stringify(v));
      return v;
    });
  }
  killAll();
  server.close();
  say({ done: true, bad });
  process.exit(bad ? 1 : 0);
})();
