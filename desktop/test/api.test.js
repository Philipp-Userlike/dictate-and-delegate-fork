'use strict';
// What the app's window asks for (main/api.js), as far as it's the same on every system.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createMethods } = require('../src/main/api');
const { Chat, Item, BUILT_IN } = require('../src/core/chat');
const { HistoryEntry } = require('../src/core/history-entry');
const { Templates } = require('../src/core/templates');
const { Cloud } = require('../src/core/cloud');
const { app } = require('./support/app');
const { hubOn } = require('./support/hub');

function setUp(t, more = {}) {
  const ctx = app(t, { platform: { system: 'Linux', computer: 'this computer', platform: 'linux', caps: () => ({}), permissions: () => ({}) }, flavor: { name: 'Dictate & Delegate' }, ...more });
  const { files } = ctx, { data } = files;
  for (const [k, n] of Object.entries({ notes: 'notes', transcripts: 'transcripts', meetingPages: 'meeting-pages', callSounds: 'call-sounds', callRecordings: 'call-recordings' })) {
    files[k] = path.join(data, n);
    fs.mkdirSync(files[k], { recursive: true });
  }
  for (const [k, n] of Object.entries({ recording: 'recording.pcm', log: 'app.log', handsFreeLog: 'handsfree.log', netLog: 'network.log', windowLog: 'window.log' })) files[k] = path.join(data, n);
  ctx.templates = new Templates({ prefs: ctx.prefs });
  ctx.cloud = new Cloud({ prefs: ctx.prefs, vault: ctx.vault });
  hubOn(ctx);
  ctx.telemetry = { clear: (all) => (ctx.cleared = all), linkChanged() {} };
  ctx.everything = { forget() {} };
  const x = { ctx, pushed: [], copied: [], opened: [], shell: { updater: () => null, push: (...a) => x.pushed.push(a), copy: (s) => x.copied.push(s), openExternal: (u) => x.opened.push(u) } };
  x.api = createMethods(ctx, x.shell);
  return x;
}

/** A kept recording; what: [who, text, more]. */
function keep(ctx, id, what, more = {}) {
  const e = HistoryEntry.create(id, 'microsoft/mai-transcribe-2.5', 65), c = new Chat();
  for (const [who, text, item] of what) c.add(new Item({ who, text, at: 5, ...item }));
  Object.assign(e.json, { status: 'complete', chat: c.json(), parts: 1, text: what.filter(([who]) => who === 'ME').map(([, text]) => text).join(' '), knownCost: '0.002', requests: 1, ...more });
  e.counted();
  ctx.history.save(e);
  return e;
}

test('theHistorySaysWhatIsWrongWithARecordingAndWhoWasInIt', (t) => {
  const { ctx, api } = setUp(t);
  keep(ctx, 'a', [['ME', 'Buy milk']], { created: 1000 });
  keep(ctx, 'b', [['ME', 'Where is it?', { handedTo: 0, request: 'b-1', sent: 'FAILED' }]], { created: 2000 });
  keep(ctx, 'c', [['ME', 'Start'], ['GAP', '', { from: 5, to: 900 }]], { created: 3000 });
  keep(ctx, 'd', [['ME', 'Make it short', { handedTo: BUILT_IN, request: 'd-1', sent: 'ANSWERED' }], ['ASSISTANT', 'Short.', { number: BUILT_IN, request: 'd-1', fresh: true }]], { created: 4000 });
  const h = api.history();
  assert.deepEqual(h.items.map((i) => [i.id, i.state, i.bad, i.robots.map((r) => r.name), i.fresh]), [
    ['d', '', false, ['Built-in assistant'], true],
    ['c', "Part of it isn't written down", true, [], false],
    ['b', 'Not sent or not answered', true, ['Ada'], false],
    ['a', '', false, [], false],
  ]);
  assert.match(h.items[3].under, /· 1:05$/);
  assert.equal(h.items[3].cost.paid, '$0.0020');
  assert.deepEqual([h.total, h.more, api.history('', 1).more], [4, 0, 3]);
});

test('theSearchFindsWhatAnybodySaidAndItsTranslation', (t) => {
  const { ctx, api } = setUp(t);
  keep(ctx, 'a', [['ME', 'Guten Tag', { tr: 'Good afternoon' }]]);
  keep(ctx, 'b', [['ME', 'x'], ['ASSISTANT', 'At the STATION', { title: 'Meeting point' }]]);
  const found = (q) => api.history(q).items.map((i) => i.id);
  assert.deepEqual([found('afternoon'), found(' station '), found('meeting p'), found('nothing like it')], [['a'], ['b'], ['b'], []]);
});

test('theDetailsShowWhatWasDoneAndWhatFailed', (t) => {
  const { ctx, api } = setUp(t);
  keep(ctx, 'a', [['ME', 'Hi']], { steps: [{ kind: 'speech', model: 'microsoft/mai-transcribe-2.5', ms: 1200, cost: 0.002 }, { kind: 'refine', model: 'a/b', ms: 300, detail: 'HTTP 503' }] });
  const d = api.details('a'), lines = JSON.stringify(d);
  assert.match(lines, /Writing it down · [^"]* · 1\.2 s · \$0\.002/);
  assert.match(lines, /0\.3 s · HTTP 503/);
  assert.equal(d.sound.kept, false);
  assert.equal(api.details('gone'), null);
  assert.throws(() => api.writeAgain('gone'), /was deleted/);
  assert.throws(() => api.preferVersion('gone'), /was deleted/);
});

test('aDeletedRecordingsCostStaysInTheMonth', (t) => {
  const { ctx, api } = setUp(t);
  keep(ctx, 'a', [['ME', 'Hi']]);
  const before = api.history().month.paid;
  api.deleteChat('a');
  const after = api.history();
  assert.deepEqual([after.total, after.month.paid], [0, before]);
  assert.match(before, /0\.002/);
});

test('aKeyThatIsRefusedIsNeverSaved', async (t) => {
  const { ctx, api } = setUp(t), url = process.env.DD_OPENROUTER_URL;
  const server = require('http').createServer((req, res) => res.writeHead(req.headers.authorization === 'Bearer good' ? 200 : 401, { 'Content-Type': 'application/json', Connection: 'close' }).end('{"data":{}}'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  process.env.DD_OPENROUTER_URL = `http://127.0.0.1:${server.address().port}/api/v1`;
  t.after(() => {
    if (url === undefined) delete process.env.DD_OPENROUTER_URL;
    else process.env.DD_OPENROUTER_URL = url;
    server.close();
  });
  await assert.rejects(api.saveKey('openrouter', 'bad'), /isn't valid/);
  assert.equal(ctx.vault.get('openrouterKey'), 'k', 'the one there was stays');
  await assert.rejects(api.saveKey('openrouter', '  '), /Paste your key/);
  await assert.rejects(api.saveKey('somewhere', 'x'), /not allowed/);
  assert.equal(await api.saveKey('openrouter', ' good '), 'Key saved');
  assert.equal(ctx.vault.get('openrouterKey'), 'good');
  await api.removeKey('openrouter');
  assert.equal(ctx.vault.get('openrouterKey'), null);
});

test('aKeyForTheOneThatTakesOverDoesntMakeItTheMainOne', async (t) => {
  const { ctx, api } = setUp(t), url = process.env.DD_MAI_URL;
  const server = require('http').createServer((req, res) => res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' }).end('{"balance":"4"}'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  process.env.DD_MAI_URL = `ws://127.0.0.1:${server.address().port}/v4`;
  t.after(() => {
    if (url === undefined) delete process.env.DD_MAI_URL;
    else process.env.DD_MAI_URL = url;
    server.close();
  });
  assert.equal(await api.saveKey('vercel', 'v', { method: 'setLiveBackup', id: 'mai' }), 'Key saved');
  assert.deepEqual([ctx.prefs.get('talkService', ''), ctx.prefs.get('talkBackup', '')], ['scribe', 'soniox,inworld,scribe,pieces,mai']);
  api.liveBackupUp('mai');
  api.liveBackupUp('mai');
  api.setLiveBackup('mai', false);
  assert.throws(() => api.setLiveBackup('other', true), /not allowed/);
  assert.equal(ctx.prefs.get('talkBackup', ''), 'soniox,-mai,inworld,scribe,pieces', 'before the one shown above it');
  assert.match(await api.saveKey('vercel', 'v'), /MAI writes down/);
  assert.equal(ctx.prefs.get('talkService', ''), 'mai');
});

test('onlyKnownSettingsAndValuesAreTaken', (t) => {
  const { ctx, api } = setUp(t);
  assert.throws(() => api.setPref('linkAddress', 'x'), /cannot be changed here/);
  assert.throws(() => api.setPref('constructor', 'x'), /cannot be changed here/);
  assert.throws(() => api.setPref('retainAudio', 'yes'));
  assert.throws(() => api.setPref('talkMine', 'xx'));
  assert.throws(() => api.setLiveService('other'));
  assert.throws(() => api.setSpeechModel('some/model'));
  assert.deepEqual(ctx.prefs.all(), {});
  api.setPref('talkMine', 'de');
  assert.equal(ctx.hub.mine(), 'de');
});

test('onlyWebAndMailAddressesAreOpened', (t) => {
  const { api, opened } = setUp(t);
  for (const no of ['file:///etc/passwd', 'javascript:alert(1)', '/bin/sh', 'smb://x']) assert.throws(() => api.openExternal(no), /not a web address/);
  api.openExternal('https://example.org');
  assert.deepEqual(opened, ['https://example.org']);
});

test('theInstructionsAreYoursOnlyWhenTheyDiffer', (t) => {
  const { ctx, api } = setUp(t), standard = api.refinePrompt().prompt;
  api.setRefinePrompt('Shorter.');
  assert.deepEqual(api.refinePrompt(), { prompt: 'Shorter.', isDefault: false });
  api.setRefinePrompt(standard + '\n');
  assert.equal(ctx.prefs.get('processingPrompt', null), '');
  assert.equal(api.refinePrompt().isDefault, true);
});

test('aTemplateNeedsANameAndAText', (t) => {
  const { api } = setUp(t);
  assert.throws(() => api.saveTemplate(null, ' ', 'x'), /a name and a text/);
  api.saveTemplate(null, 'Offer', 'Dear …\n' + 'x'.repeat(200));
  const [one] = api.templates();
  assert.equal(one.name, 'Offer');
  assert.ok(one.preview.startsWith('Dear … x') && one.preview.endsWith('…'));
  api.deleteTemplate(one.id);
  assert.deepEqual(api.templates(), []);
});

test('whatAnAssistantsPageDoesSaysWhyItCannot', async (t) => {
  const { ctx, api } = setUp(t);
  const r = await api.connectLink(0, 'hello');
  assert.equal(r.ok, false);
  assert.match(r.message, /isn't a complete link/);
  ctx.hub.now = { stopped: false, session: { view: () => ({ assistant: 0 }) } };
  for (const what of [api.connectLink(0, 'https://example.org/#k'), api.forgetLink(0)]) assert.match((await what).message, /recording for it right now/);
  ctx.hub.now = null;
});

test('deletingEverythingLeavesNothing', async (t) => {
  const { ctx, api } = setUp(t), { files } = ctx;
  keep(ctx, 'a', [['ME', 'Private words']]);
  ctx.attachments.addText('Private text');
  const sound = path.join(files.data, 'x.pcm');
  fs.writeFileSync(sound, Buffer.alloc(64_000, 1));
  ctx.archive.retain('a', sound);
  fs.rmSync(sound);
  for (const f of [files.recording, files.log, files.netLog, path.join(files.transcripts, 'old.json'), path.join(files.meetingPages, 'old.html'), path.join(files.callRecordings, 'c.pcm'), path.join(files.recordings, 'b.0.pcm')]) fs.writeFileSync(f, 'Private words');
  fs.mkdirSync(path.join(files.callSounds, 'call'));
  fs.writeFileSync(path.join(files.callSounds, 'call', '1.pcm'), 'Private words');
  ctx.prefs.set('profileAbout', 'Private words');
  assert.equal(await api.deleteLocalData(), 'Everything is deleted');
  const left = fs.readdirSync(files.data, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => f.name);
  assert.deepEqual(left, []);
  assert.deepEqual([ctx.prefs.all(), ctx.vault.get('openrouterKey'), ctx.cleared], [{}, null, true]);
});

test('whatCannotBeDeletedIsNamedAndTheRestGoes', async (t) => {
  const { ctx, api } = setUp(t);
  keep(ctx, 'a', [['ME', 'Hi']]);
  ctx.archive.deleteAll = () => { throw new Error('EPERM'); };
  await assert.rejects(api.deleteLocalData(), /Not everything could be deleted\. Left: the sound$/);
  assert.equal(ctx.history.all().length, 0);
});

test('nothingIsDeletedNorUpdatedWhileSomethingGoesOn', async (t) => {
  const { ctx, api } = setUp(t);
  keep(ctx, 'a', [['ME', 'Hi']]);
  ctx.hub.busy.push('a');
  await assert.rejects(api.deleteLocalData(), /still being written down or sent/);
  ctx.hub.busy.length = 0;
  ctx.hub.now = {};
  await assert.rejects(api.deleteLocalData(), /Stop it first/);
  await assert.rejects(api.installUpdate(), /Stop it first/);
  ctx.hub.now = null;
  assert.equal(ctx.history.all().length, 1);
});
