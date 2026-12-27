'use strict';
// Does the update from 1.2.0 lose anything, and does the way back? Both versions take turns on one
// data folder, with made-up services and made-up data:
//
//   scripts/upgrade.sh        (gets 1.2.0's code out of git, starts a screen, runs this)
//
// 1. 1.2.0 is used: settings, keys, a dictation, Refine, an assistant, a call, a transcript. Then it's
//    killed in the middle of a dictation, and has sound of two calls that nobody wrote down.
// 2. The new version opens the folder. 3. 1.2.0 opens it again. 4. The new version opens it again.

const { spawn, execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert/strict');

const ROOT = path.join(__dirname, '..'), OLD = path.resolve(process.argv[2]), PORT = process.env.DD_LINK_PORT || '18763';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-upgrade-')), data = path.join(tmp, 'data');
let child = null;
const end = () => {
  try {
    if (child) process.kill(-child.pid, 'SIGKILL');
  } catch {
    /* Gone already. */
  }
};
process.on('exit', () => {
  end();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
});
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => process.exit(130));

async function run(root, step, name, more = {}) {
  const report = path.join(tmp, name + '.json'), at = Date.now();
  let said = '';
  child = spawn(require('electron'), ['-r', path.join(root, 'test/support/die-with-parent.js'), '-r', path.join(ROOT, 'test/support/watch-network.js'), root, '--no-sandbox'], {
    cwd: root,
    detached: true,
    env: { ...process.env, DD_E2E: path.join(root, 'test/e2e/upgrade.e2e.js'), DD_STEP: step, DD_REPORT: report, DD_USER_DATA: data, DD_FAKE_MIC: path.join(tmp, 'mic.wav'), DD_LINK_PORT: PORT, DD_CLOUD_HOST: '127.0.0.1:9', DD_FLAVOR: '', DD_SCRIBE_URL: 'ws://127.0.0.1:9', DD_TRACE: path.join(tmp, name + '.log'), ...more },
  });
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (said += d));
  const timer = setTimeout(end, 90_000);
  await new Promise((r) => child.on('exit', r));
  clearTimeout(timer);
  end();
  if (!fs.existsSync(report) || (!['left', 'killed'].includes(step) && !/E2E .*: OK/.test(said))) {
    const log = path.join(tmp, name + '.log');
    console.log(`${name}: did not run through\n${said.split('\n').filter((l) => l.trim() && !/dbus|GPU|gpu|viz|sandbox/.test(l)).slice(-30).join('\n')}\n${fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').slice(-25).join('\n') : ''}`);
    process.exit(1);
  }
  console.log(`ran    ${name} (${Math.round((Date.now() - at) / 1000)} s)`);
  return JSON.parse(fs.readFileSync(report, 'utf8'));
}

const hash = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const files = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name)) : []);
const yes = (what) => console.log('yes    ' + what);

(async () => {
  execFileSync('python3', ['scripts/make-test-wav.py', path.join(tmp, 'mic.wav'), '7', 'call'], { cwd: ROOT });
  await run(OLD, 'fill', '1-old-used');
  const before = await run(OLD, 'look', '2-old-opened');
  await run(OLD, 'left', '3-old-killed');
  const sound = Buffer.alloc(32 * 3000);
  for (let i = 0; i < sound.length; i += 2) sound.writeInt16LE(Math.round(Math.sin(i / 9) * 6000), i);
  const part = path.join(data, 'call-sounds', '7d0c1c8e-7f5b-4a3e-9a6f-0b8f4b1d2e3a');
  fs.mkdirSync(path.join(data, 'call-recordings'), { recursive: true });
  fs.mkdirSync(part, { recursive: true });
  fs.writeFileSync(path.join(data, 'call-recordings', '5b0c1c8e-7f5b-4a3e-9a6f-0b8f4b1d2e3a.pcm'), sound);
  fs.writeFileSync(path.join(part, '00000000.pcm'), sound);
  fs.writeFileSync(path.join(part, '00000001.going'), sound);

  // What the way back needs: these stay as they are, byte for byte.
  const kept = ['transcripts', 'call-recordings', 'call-sounds', 'recording.pcm'].flatMap((n) => (fs.existsSync(path.join(data, n)) && fs.statSync(path.join(data, n)).isDirectory() ? files(path.join(data, n)) : [path.join(data, n)])).filter((f) => fs.existsSync(f));
  assert.ok(kept.some((f) => f.endsWith('recording.pcm')), 'the dictation it was killed in');
  const was = Object.fromEntries(kept.map((f) => [f, hash(f)]));
  const seen = path.join(tmp, '2-old-opened.json');

  const now = await run(ROOT, 'first', '4-new', { DD_BEFORE: seen });
  yes('settings, keys, shortcuts, words, templates, notes, their sound and the assistant are there; what was left is written down; a new recording works');
  for (const [f, h] of Object.entries(was)) assert.equal(fs.existsSync(f) && hash(f), h, path.relative(data, f) + ' is as 1.2.0 left it');
  yes(`${kept.length} files 1.2.0 needs are untouched`);

  await run(ROOT, 'killed', '4b-new-killed', { DD_BEFORE: seen });
  const back = await run(OLD, 'look', '5-old-again');
  for (const [k, v] of Object.entries(before.keys)) assert.equal(back.keys[k], v, k);
  assert.deepEqual(back.settings, before.settings);
  assert.deepEqual(back.link, before.link);
  assert.deepEqual(back.transcripts, before.transcripts);
  for (const n of before.notes) assert.equal(back.notes.find((m) => m.id === n.id)?.text, n.text);
  const made = back.notes.find((n) => n.id === now.made);
  assert.ok(made && /When is the viewing/.test(JSON.stringify(made)), "the new version's recording is in 1.2.0's history");
  assert.ok(back.pages.notes.includes('viewing') || back.pages.home.includes('viewing'), 'and shows there: ' + back.pages.notes.slice(0, 600));
  yes('back in 1.2.0: everything from before, and what was recorded since');

  // The dictation it was killed in still waits in 1.2.0, which has it written down before a new one.
  await run(OLD, 'retry', '6-old-writes-down-its-own');
  await run(OLD, 'use', '6b-old-used-again');
  yes('1.2.0 works on that folder');
  const again = await run(ROOT, 'again', '7-new-again', { DD_BEFORE: seen });
  assert.deepEqual(now.ids.filter((i) => !again.ids.includes(i)), []);
  yes('forward again: nothing twice, nothing gone; the recording the new version was killed in is there, its end written down from the sound');
  const prefs = path.join(data, 'prefs.json');
  for (const last of ['there', 'gone']) {
    fs.writeFileSync(prefs, fs.readFileSync(prefs, 'utf8').slice(0, 40));
    if (last === 'gone') fs.rmSync(prefs + '.last', { force: true });
    await run(ROOT, 'damaged', '8-new-damaged-settings-' + last, { DD_BEFORE: seen, DD_LAST: last });
    assert.match(fs.readFileSync(path.join(tmp, `8-new-damaged-settings-${last}.log`), 'utf8'), /problem: Your settings couldn't be read/);
  }
  yes('a damaged settings file: the app starts, says so, and uses the last ones that could be read');
  process.exit(0);
})().catch((e) => {
  console.log('NO     ' + e.message);
  process.exit(1);
});
