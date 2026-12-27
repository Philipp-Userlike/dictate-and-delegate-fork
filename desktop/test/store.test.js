'use strict';
// Files cut off in the middle: what they held isn't lost silently.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { FilePrefs } = require('../src/core/store');
const { HistoryStore } = require('../src/core/history-store');
const { HistoryEntry } = require('../src/core/history-entry');

const folder = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('aDamagedSettingsFileIsKeptAndTheLastGoodOnesAreUsed', (t) => {
  const file = path.join(folder(t), 'prefs.json');
  assert.equal(new FilePrefs(file).broken, null, 'the first start');
  const p = new FilePrefs(file);
  p.set('hotkey', 'Alt+D');
  new FilePrefs(file); // A start that could read them.
  const whole = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, whole.slice(0, 9));
  const again = new FilePrefs(file);
  assert.equal(again.get('hotkey', ''), 'Alt+D');
  assert.ok(again.broken.from > 0);
  assert.equal(fs.readFileSync(again.broken.aside, 'utf8'), whole.slice(0, 9));
  const next = new FilePrefs(file); // Nothing was changed in between.
  assert.equal(next.get('hotkey', ''), 'Alt+D');
  assert.equal(next.broken, null, 'said once');
  fs.rmSync(file);
  assert.equal(new FilePrefs(file).get('hotkey', ''), 'Alt+D', 'gone altogether');
});

test('withoutAGoodOneTheyStartAgainAndItSaysSo', (t) => {
  const file = path.join(folder(t), 'prefs.json');
  fs.writeFileSync(file, '{"a":');
  const p = new FilePrefs(file);
  assert.deepEqual(p.all(), {});
  assert.equal(p.broken.from, 0);
  assert.ok(fs.existsSync(p.broken.aside));
});

test('aNoteThatCantBeReadIsNamedOnceAndStays', (t) => {
  const dir = folder(t), h = new HistoryStore(dir), told = [];
  h.onDamaged = (files) => told.push(files);
  h.save(HistoryEntry.create('good', 'm', 1));
  h.save(HistoryEntry.create('bad', 'm', 1));
  fs.writeFileSync(h.file('bad'), '{"id":"b');
  assert.deepEqual(h.all().map((e) => e.id()), ['good']);
  h.all();
  assert.deepEqual(told, [[h.file('bad')]]);
  assert.ok(fs.existsSync(h.file('bad')));
});
