'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { wordsOf, problemOf } = require('../src/platform/accelerator');
const { Shortcuts } = require('../src/platform/shortcuts');
const { SealedVault, PLAIN, SEALED } = require('../src/platform/sealed-vault');
const { parseDisplay, cookie } = require('../src/platform/x11');
const { same } = require('../src/platform/windows-uia');

test('aShortcutReadsAsOnEachSystem', () => {
  assert.equal(wordsOf('Control+Shift+Space', 'darwin'), '⌃⇧Space');
  assert.equal(wordsOf('Shift+Command+Control+d', 'darwin'), '⌃⇧⌘D');
  assert.equal(wordsOf('Control+Shift+Space', 'win32'), 'Ctrl+Shift+Space');
  assert.equal(wordsOf('Super+Shift+D', 'win32'), 'Win+Shift+D');
  assert.equal(wordsOf('Super+Shift+D', 'linux'), 'Super+Shift+D');
  assert.equal(wordsOf('', 'linux'), '');
});

test('aShortcutThatCantWorkIsRefusedWithTheReason', () => {
  assert.match(problemOf('Alt+Shift+Space', 'darwin'), /add ⌃ or ⌘/);
  assert.match(problemOf('Shift+D', 'win32'), /add Ctrl, Alt or the Windows key/);
  assert.equal(problemOf('F9', 'linux'), '');
  assert.equal(problemOf('Control+Shift+Space', 'darwin'), '');
});

/** Electron's globalShortcut; taken: what other programs have. */
function fakeShortcuts(taken = []) {
  const on = new Map();
  return { on, register: (a, fn) => !taken.includes(a) && !!on.set(a, fn), unregister: (a) => on.delete(a) };
}
const shortcuts = (globalShortcut, opts = {}) => new Shortcuts({ globalShortcut, log: () => {}, problem: () => '', taken: (a) => a + ' is taken', defaults: {}, ...opts });

test('shortcutsAreSetReplacedAndSayWhenTakenByAnotherProgram', () => {
  const g = fakeShortcuts(['Alt+X']);
  const s = shortcuts(g);
  assert.deepEqual(s.register('dictate', 'Alt+D', () => 1), { ok: true, error: '' });
  assert.deepEqual(s.register('dictate', 'Alt+E', () => 1), { ok: true, error: '' });
  assert.deepEqual([...g.on.keys()], ['Alt+E']);
  assert.deepEqual(s.register('call', 'Alt+X', () => 1), { ok: false, error: 'Alt+X is taken' });
  assert.match(s.register('call', 'alt+e', () => 1).error, /already use/);
});

test('whileOneIsRecordedNoneFiresAndTheyComeBack', () => {
  const g = fakeShortcuts();
  const s = shortcuts(g);
  s.register('dictate', 'Alt+D', () => 1);
  s.suspend(true);
  assert.equal(g.on.size, 0);
  assert.ok(s.register('call', 'Alt+C', () => 1).ok); // Set while the recorder listens: from then on.
  assert.equal(g.on.size, 0);
  assert.deepEqual(s.suspend(false), []);
  assert.deepEqual([...g.on.keys()], ['Alt+D', 'Alt+C']);
});

test('theWholeInterfaceGetsThroughAndAFailureIsAnAnswer', async () => {
  const { wrap } = require('../src/platform');
  const logged = [], copied = [];
  const g = fakeShortcuts();
  const boom = () => {
    throw new Error('boom');
  };
  const p = wrap({ caps: () => 'caps', computer: 'this computer', shortcuts: shortcuts(g, { defaults: { dictate: 'Alt+D' } }), insert: async () => boom(), replace: boom, copy: (t) => copied.push(t), openSettings: boom, autostart: { get: () => true, set: boom }, tray: boom }, { platform: 'linux', log: (l) => logged.push(l) });
  assert.equal(p.computer, 'this computer');
  assert.deepEqual(p.shortcuts.defaults, { dictate: 'Alt+D' });
  assert.ok(p.shortcuts.register('dictate', 'Alt+D', () => 1).ok);
  assert.equal(p.shortcuts.check('Alt+D'), '');
  p.shortcuts.suspend(true);
  assert.equal(g.on.size, 0);
  assert.deepEqual(p.shortcuts.suspend(false), []);
  p.shortcuts.unregisterAll();
  assert.equal(g.on.size, 0);
  assert.equal(p.shortcuts.command('dictate'), null);
  assert.deepEqual(await p.insert('hello'), { how: 'copied', why: 'failed', say: 'Copied: inserting failed (boom).' });
  assert.deepEqual(copied, ['hello']);
  assert.equal(p.replace('a', 'b'), null);
  assert.match(p.openSettings('x').error, /boom/);
  assert.match(p.autostart.set(true).error, /boom/);
  assert.equal(p.tray({}).ok, false);
  assert.ok(logged.length >= 5);
});

// ------------------------------------------------------------------ the keys

/** A keyring: seals by reversing; locked: gives no answer; gone: another key than before. */
function fakeKeyring() {
  const k = { locked: false, id: 'a', refuses: false };
  const answer = async (fn) => {
    while (k.locked) await new Promise((r) => setTimeout(r, 5));
    return fn();
  };
  k.safe = {
    isAsyncEncryptionAvailable: () => answer(() => true),
    encryptStringAsync: (s) =>
      answer(() => {
        if (k.refuses) throw new Error('refused');
        return Buffer.from(k.id + [...s].reverse().join(''));
      }),
    decryptStringAsync: (b) =>
      answer(() => {
        const s = b.toString();
        if (s[0] !== k.id) throw new Error('another key');
        return { result: [...s.slice(1)].reverse().join(''), shouldReEncrypt: false };
      }),
  };
  return k;
}
const folder = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-vault-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const open = async (dir, k, opts = {}) => {
  const v = new SealedVault(dir, { safe: k && k.safe, protection: () => (k ? 'the keyring' : ''), openMs: 40, ...opts });
  await v.load();
  return v;
};
const read = (dir, name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));

test('keysAreEncryptedWhereTheSystemCanAndReadBack', async (t) => {
  const dir = folder(t), k = fakeKeyring();
  const v = await open(dir, k);
  v.set('openrouterKey', 'sk-made-up');
  await v.flush();
  assert.ok(!fs.existsSync(path.join(dir, PLAIN)));
  assert.ok(!fs.readFileSync(path.join(dir, SEALED), 'utf8').includes('sk-made-up'));
  assert.equal((await open(dir, k)).get('openrouterKey'), 'sk-made-up');
  assert.ok(v.how().protected);
});

test('withoutAKeyringTheyAreInAFileOnlyYouCanReadAndMoveOnceThereIsOne', async (t) => {
  const dir = folder(t);
  const v = await open(dir, null);
  v.set('a', '1');
  await v.flush();
  assert.equal(v.how().protected, false);
  assert.deepEqual(read(dir, PLAIN), { a: '1' });
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, PLAIN)).mode & 0o777, 0o600);
  const w = await open(dir, fakeKeyring());
  await w.flush();
  assert.ok(!fs.existsSync(path.join(dir, PLAIN)));
  assert.equal(w.get('a'), '1');
});

test('aLockedKeyringLosesNothingAndTheKeysComeOnceItOpens', async (t) => {
  const dir = folder(t), k = fakeKeyring();
  const v = await open(dir, k);
  v.set('a', '1');
  v.set('b', '2');
  await v.flush();
  k.locked = true;
  const opened = [];
  const w = await open(dir, k, { onOpened: (names) => opened.push(...names) });
  assert.equal(w.get('a'), null);
  assert.deepEqual(w.how().locked.map((l) => l.name), ['a', 'b']);
  w.set('b', '3'); // Entered again meanwhile, and saved although the keyring is locked.
  await w.flush();
  assert.deepEqual(read(dir, PLAIN), { b: '3' });
  assert.ok(read(dir, SEALED).a);
  k.locked = false;
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual([w.get('a'), w.get('b'), opened], ['1', '3', ['a']]);
  const x = await open(dir, k);
  await x.flush();
  assert.deepEqual([x.get('a'), x.get('b')], ['1', '3']);
});

test('aKeyringThatIsGoneIsSaidTheOldKeyStaysInTheFileAndANewOneWorks', async (t) => {
  const dir = folder(t), k = fakeKeyring();
  const v = await open(dir, k);
  v.set('a', '1');
  await v.flush();
  const other = fakeKeyring();
  other.id = 'z';
  const w = await open(dir, other);
  assert.deepEqual(w.how().locked, [{ name: 'a', why: 'another key' }]);
  w.set('b', '2');
  await w.flush();
  assert.ok(read(dir, SEALED).a && read(dir, SEALED).b);
  assert.equal((await open(dir, k)).get('a'), '1'); // The old keyring is back.
});

test('aKeyThatCantBeEncryptedIsKeptInThePlainFileAndIsTheNewerOne', async (t) => {
  const dir = folder(t), k = fakeKeyring();
  const v = await open(dir, k);
  v.set('a', 'old');
  await v.flush();
  k.refuses = true;
  v.set('a', 'new');
  await v.flush();
  assert.equal((await open(dir, k)).get('a'), 'new');
});

test('aKeyFileThatCantBeReadIsKeptAside', async (t) => {
  const dir = folder(t);
  fs.writeFileSync(path.join(dir, SEALED), '{"a": "b');
  const v = await open(dir, fakeKeyring());
  assert.ok(v.broken);
  v.set('c', '1');
  await v.flush();
  assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith('secrets-sealed-unreadable-')).length, 1);
});

// ------------------------------------------------------------------ X11, UI Automation

test('whereAnXDisplayIsAndItsCookie', () => {
  assert.deepEqual(parseDisplay(':1.0'), { host: '', number: 1 });
  assert.deepEqual(parseDisplay('unix:0'), { host: '', number: 0 });
  assert.deepEqual(parseDisplay('localhost:10.0'), { host: 'localhost', number: 10 });
  assert.equal(parseDisplay(''), null);
  const part = (s) => Buffer.concat([Buffer.from([0, s.length]), Buffer.from(s)]);
  const entry = (family, address, number, data) => Buffer.concat([Buffer.from([family >> 8, family & 255]), part(address), part(number), part('MIT-MAGIC-COOKIE-1'), part(data)]);
  const file = Buffer.concat([entry(256, 'other', '0', 'no'), entry(256, 'here', '0', 'zero'), entry(256, 'here', '1', 'one')]);
  assert.equal(cookie(file, 1, 'here').toString(), 'one');
  assert.equal(cookie(file, 0, 'here').toString(), 'zero');
  assert.equal(cookie(file, 7, 'here'), null);
});

test('lineBreaksAndSpacesOfOtherProgramsCountAsTheSame', () => {
  assert.equal(same('a\r\nb\rc\u00a0d'), 'a\nb\nc d');
});

test('everything one file takes from another is there, also in what runs on another system only', () => {
  const src = path.join(__dirname, '..', 'src'), missing = [];
  for (const file of fs.readdirSync(src, { recursive: true }).filter((f) => f.endsWith('.js'))) {
    const at = path.join(src, file);
    for (const [, wanted] of fs.readFileSync(at, 'utf8').matchAll(/require\('(\.[^']*)'\)/g))
      try {
        require.resolve(path.resolve(path.dirname(at), wanted));
      } catch {
        missing.push(`${file}: ${wanted}`);
      }
  }
  assert.deepEqual(missing, []);
});

test('anUnpackedCopyMakesItsOwnMenuEntryAndKeepsItRight', () => {
  const { keepEntry } = require('../src/platform/desktop-entry');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-entry-')), icon = path.join(home, 'i.png');
  fs.writeFileSync(icon, 'png');
  const at = { id: 'app.test', name: 'Dictate & Delegate', icon, scheme: 'x-test', home }, file = path.join(home, 'applications', 'app.test.desktop');
  assert.equal(keepEntry({ ...at, exec: '/home/a/My Apps/100%/dd' }), true);
  assert.match(fs.readFileSync(file, 'utf8'), /^Exec="\/home\/a\/My Apps\/100%%\/dd" %U$/m);
  assert.match(fs.readFileSync(file, 'utf8'), /^MimeType=x-scheme-handler\/x-test;$/m);
  assert.equal(keepEntry({ ...at, exec: '/home/a/My Apps/100%/dd' }), false);
  assert.equal(keepEntry({ ...at, exec: '/opt/moved/dd' }), true, 'it was moved');
  assert.match(fs.readFileSync(file, 'utf8'), /^Exec=\/opt\/moved\/dd --toggle$/m);
  fs.rmSync(home, { recursive: true });
});
