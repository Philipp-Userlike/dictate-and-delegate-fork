'use strict';
// What 1.2.0 kept beside its history becomes recordings: once, nothing lost, its files left alone for a month.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { bring, entry, nameId, TAKEN, KEEP_MS } = require('../src/core/old-data');
const { Chat } = require('../src/core/chat');
const { HistoryEntry } = require('../src/core/history-entry');
const audioFiles = require('../src/core/audio-files');
const { app } = require('./support/app');
const { hubOn } = require('./support/hub');

const tone = (ms, value = 3000) => Buffer.from(Int16Array.from({ length: ms * 16 }, (_, i) => (i % 40 < 20 ? value : -value)).buffer);

function setUp(t) {
  const ctx = app(t);
  const { files } = ctx, { data } = files;
  Object.assign(files, { transcripts: path.join(data, 'transcripts'), recording: path.join(data, 'recording.pcm'), callRecordings: path.join(data, 'call-recordings'), callSounds: path.join(data, 'call-sounds') });
  for (const d of [files.transcripts, files.callRecordings, files.callSounds]) fs.mkdirSync(d);
  hubOn(ctx);
  ctx.problem = (p) => ctx.told.push(p);
  return ctx;
}

const all = (ctx) => ctx.history.all().map((e) => e.json);
const items = (json) => Chat.from(json.chat).items;
const TALK = { kind: 'transcript', startedAt: 1_790_000_000_000, endedAt: 1_790_000_060_000, recordedMs: 60_000, turns: [
  { speaker: 'A', text: 'Good morning.', at: 1_790_000_001_000 }, { speaker: 'B', text: 'Hello.', at: 1_790_000_002_000 }, { kind: 'gap', text: '' }, { speaker: '~1', text: 'music', at: 1_790_000_003_000 },
] };
const transcript = (ctx, name, o = TALK) => {
  const f = path.join(ctx.files.transcripts, name + '.json');
  fs.writeFileSync(f, typeof o === 'string' ? o : JSON.stringify(o));
  return f;
};

test('aTranscriptBecomesARecordingWithItsPeopleAndItsSound', async (t) => {
  const ctx = setUp(t), file = transcript(ctx, '20261203-140512');
  fs.writeFileSync(file.replace('.json', '.wav'), audioFiles.wav(tone(1000)));
  await bring(ctx);
  const [e] = all(ctx);
  assert.equal(e.id, nameId('transcript 20261203-140512'));
  assert.deepEqual([e.created, e.endedAt, e.duration, e.status, e.page], [TALK.startedAt, TALK.endedAt, 60, 'complete', '20261203-140512']);
  assert.deepEqual(items(e).map((i) => [i.who, i.number, i.text]), [['OTHER', 1, 'Good morning.'], ['OTHER', 2, 'Hello.'], ['OTHER', 1, '[music]']]);
  assert.ok(ctx.archive.get(e.id));
  assert.ok(fs.existsSync(file), 'its own file stays');
  assert.deepEqual(fs.readdirSync(ctx.files.transcripts).sort(), ['20261203-140512.json', '20261203-140512.wav']);
  assert.deepEqual(ctx.told, []);
});

test('aConversationKeepsWhoSaidWhatAndItsTranslation', () => {
  const e = entry({ kind: 'conversation', startedAt: 5, turns: [{ who: 'me', text: 'Hello', lang: 'en', tr: 'Hallo', trLang: 'de' }, { who: 'them', text: 'Guten Tag', lang: 'de' }, { who: 'them', greeting: true, text: 'I translate.' }] }, 'x');
  assert.deepEqual(items(e.json).map((i) => [i.who, i.text, i.tr]), [['ME', 'Hello', 'Hallo'], ['OTHER', 'Guten Tag', '']]);
  assert.equal(entry({ turns: [{ text: ' ' }, null, { kind: 'note', text: 'Paused' }] }, 'x'), null, 'nobody said anything');
});

test('brokenFilesAreSaidStayAndDoNotHoldUpTheRest', async (t) => {
  const ctx = setUp(t), broken = transcript(ctx, '1-broken', '{"turns": [{"te');
  transcript(ctx, '2-whole');
  fs.writeFileSync(path.join(ctx.files.callRecordings, 'not a recording.pcm'), tone(1000));
  await bring(ctx);
  assert.equal(all(ctx).length, 1);
  assert.equal(ctx.told.length, 1);
  assert.match(ctx.told[0].text, /1-broken\.json/);
  assert.match(ctx.told[0].text, /not a recording/);
  assert.ok(fs.existsSync(broken));
  // Readable at the next start: it's taken then.
  transcript(ctx, '1-broken');
  ctx.told.length = 0;
  await bring(ctx);
  assert.equal(all(ctx).length, 2);
  assert.ok(!ctx.told[0].text.includes('1-broken'));
});

test('takenOnceAlsoWhenItWasDeletedSince', async (t) => {
  const ctx = setUp(t);
  transcript(ctx, 'a');
  await bring(ctx);
  await bring(ctx);
  assert.equal(all(ctx).length, 1);
  ctx.hub.delete(all(ctx)[0].id);
  await bring(ctx);
  assert.equal(all(ctx).length, 0);
  // The list lost (a crash before it was written): still one recording.
  transcript(ctx, 'b');
  await bring(ctx);
  ctx.prefs.remove(TAKEN);
  fs.rmSync(path.join(ctx.files.transcripts, 'a.json'));
  await bring(ctx);
  assert.equal(all(ctx).length, 1);
});

test('afterAMonthTheOldFilesGoTheRecordingStays', async (t) => {
  const ctx = setUp(t), file = transcript(ctx, 'a'), wav = file.replace('.json', '.wav'), call = path.join(ctx.files.callRecordings, 'c-1.pcm');
  fs.writeFileSync(wav, audioFiles.wav(tone(1000)));
  fs.writeFileSync(call, tone(1000));
  await bring(ctx);
  const age = (ms) => ctx.prefs.set(TAKEN, Object.fromEntries(Object.keys(ctx.prefs.get(TAKEN, {})).map((k) => [k, Date.now() - ms])));
  age(KEEP_MS - 60_000);
  await bring(ctx);
  assert.ok(fs.existsSync(file) && fs.existsSync(wav) && fs.existsSync(call));
  age(KEEP_MS + 60_000);
  await bring(ctx);
  assert.deepEqual([file, call].filter((f) => fs.existsSync(f)), []);
  assert.ok(fs.existsSync(wav), 'a sound you had kept as a file on this computer is yours');
  assert.equal(all(ctx).length, 2);
});

test('soundNobodyWroteDownIsAGapThatWaits', async (t) => {
  const ctx = setUp(t);
  ctx.prefs.set('sessionId', 's-1');
  ctx.prefs.set('sessionCreated', 1_790_000_000_000);
  fs.writeFileSync(ctx.files.recording, tone(4000));
  const e = HistoryEntry.create('s-1', 'm', 4);
  Object.assign(e.json, { status: 'needs attention', text: 'The first half', offset: 2000 * 32, transcribeFailed: 'no network', chiefWanted: true });
  ctx.history.save(e);
  await bring(ctx);
  const [j] = all(ctx);
  assert.deepEqual(items(j).map((i) => [i.who, i.text, i.from, i.to]), [['ME', 'The first half', 0, 2000], ['GAP', '', 2000, 4000]]);
  assert.deepEqual([j.interrupted, 'transcribeFailed' in j], [true, false]);
  assert.ok(items(j).every((i) => !i.request), 'nothing of it goes to anybody by itself');
  assert.equal(fs.statSync(ctx.hub.file('s-1', 0)).size, 4000 * 32);
  assert.ok(fs.existsSync(ctx.files.recording));
});

test('aDictationThatWasWrittenDownAfterAllIsNotThereTwice', async (t) => {
  const ctx = setUp(t);
  ctx.prefs.set('sessionId', 's-1');
  fs.writeFileSync(ctx.files.recording, tone(1000));
  const e = HistoryEntry.create('s-1', 'm', 1);
  Object.assign(e.json, { status: 'complete', text: 'Done' });
  ctx.history.save(e);
  await bring(ctx);
  assert.equal(all(ctx)[0].text, 'Done');
  assert.equal('chat' in all(ctx)[0], false);
  // The next one in the same file is another.
  ctx.prefs.set('sessionId', 's-2');
  await bring(ctx);
  assert.equal(all(ctx).length, 2);
});

test('aCallItWasClosedInComesInOrderAndSaysWhatIsMissing', async (t) => {
  const ctx = setUp(t), dir = path.join(ctx.files.callSounds, 'call-1');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ words: 'Said before', from: 2, parts: [], lengths: { 3: 2000 * 32 } }));
  fs.writeFileSync(path.join(dir, '00000001.pcm'), tone(1000, 100)); // Written down already.
  fs.writeFileSync(path.join(dir, '00000003.pcm'), tone(1000, 300)); // Cut short: 2 s were in it.
  fs.writeFileSync(path.join(dir, '00000002.pcm'), tone(1000, 200));
  await bring(ctx);
  const [j] = all(ctx), sound = fs.readFileSync(ctx.hub.file('call-1', 0));
  assert.deepEqual(items(j).map((i) => [i.who, i.text]), [['ME', 'Said before'], ['GAP', '']]);
  assert.deepEqual([sound.length, sound.readInt16LE(0), sound.readInt16LE(1000 * 32)], [2000 * 32, 200, 300]);
  assert.match(ctx.told.find((p) => p.id === 'old-call:call-1').text, /1 s of it can't be read/);
  assert.equal(fs.readdirSync(dir).length, 4, 'gathered in a copy: 1.2.0 finds its own as they were');
  assert.deepEqual(fs.readdirSync(ctx.files.data).filter((n) => n.startsWith('.old-call')), []);
});

test('withoutRoomForTheSoundItIsSaidAndTriedAgain', async (t) => {
  const ctx = setUp(t), { save } = ctx.history;
  fs.writeFileSync(path.join(ctx.files.callRecordings, 'c-1.pcm'), tone(1000));
  ctx.history.save = () => { throw new Error('No room.'); };
  await bring(ctx);
  assert.match(ctx.told[0].text, /No room/);
  ctx.history.save = save;
  ctx.hub.recover(); // As the start goes on: what is half there doesn't stand in the way.
  await bring(ctx);
  assert.equal(all(ctx).length, 1);
  assert.ok(fs.existsSync(ctx.hub.file('c-1', 0)));
});
