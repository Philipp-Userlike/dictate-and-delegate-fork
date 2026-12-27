'use strict';
// Writing recordings down in the background, and what a note is for going on from there.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const writer = require('../src/core/writer');
const outbox = require('../src/core/outbox');
const links = require('../src/core/link');
const flow = require('../src/core/note-flow');
const { HistoryEntry } = require('../src/core/history-entry');
const { Busy } = require('../src/core/openrouter');
const { waitFor, deferred } = require('../src/core/util');
const { app } = require('./support/app');
const { linkServer } = require('./support/link-server');

const SECOND = 32_000;
/** So many seconds of a loud tone. */
function sound(seconds) {
  const b = Buffer.alloc(Math.round(SECOND * seconds));
  for (let i = 0; i + 1 < b.length; i += 2) b.writeInt16LE((i / 2) % 40 < 20 ? 3000 : -3000, i);
  return b;
}

/** A note with its sound waiting to be written down. */
function record(ctx, id, pcm = sound(1), more = {}) {
  const e = HistoryEntry.create(id, 'microsoft/mai-transcribe-2.5', pcm.length / SECOND);
  Object.assign(e.json, more);
  writer.save(ctx, e);
  fs.mkdirSync(writer.recordings(ctx), { recursive: true });
  fs.writeFileSync(writer.recording(ctx, id), pcm);
  return e;
}

const settled = (ctx, id) => waitFor(() => !writer.transcribing(ctx, id));

test('itIsWrittenDownAndItsSoundIsKept', async (t) => {
  const hub = { calls: [], written: (id, failed) => (hub.calls.push([id, failed]), true), writing() {} };
  const ctx = app(t, { hub, transcribe: async () => ({ text: 'Two eggs.', cost: 0.0006 }) });
  record(ctx, 'n1');
  writer.write(ctx, 'n1');
  assert.equal(writer.transcribing(ctx, 'n1'), true);
  await settled(ctx, 'n1');
  const e = writer.load(ctx, 'n1');
  assert.equal(e.json.status, 'complete');
  assert.equal(e.text(), 'Two eggs.');
  assert.equal(e.json.original, 'Two eggs.');
  assert.equal(e.json.knownCost, '0.0006');
  assert.deepEqual(hub.calls, [['n1', null]]);
  assert.equal(fs.existsSync(writer.recording(ctx, 'n1')), false);
  assert.ok(ctx.archive.get('n1'));
  assert.ok(ctx.of('notes').includes('n1'));
});

test('aBusyModelIsTriedAgainWithTheOther', async (t) => {
  const asked = [], why = [];
  const ctx = app(t, {
    hub: { written: () => true, writing: (id, w) => why.push(w) },
    transcribe: async (wav, model) => {
      asked.push(model);
      if (asked.length < 3) throw new Busy(503, 'HTTP 503');
      return { text: 'Hello', cost: null };
    },
  });
  ctx.prefs.set('fallbackModel', 'openai/gpt-transcribe');
  record(ctx, 'n1');
  writer.write(ctx, 'n1');
  await waitFor(() => why.length === 2, 8000);
  await waitFor(() => !writer.transcribing(ctx, 'n1'), 8000);
  assert.equal(writer.load(ctx, 'n1').text(), 'Hello');
  assert.equal(writer.load(ctx, 'n1').json.unconfirmed, 0, 'a 503 was not run, so not charged');
  assert.deepEqual(asked, ['microsoft/mai-transcribe-2.5', 'microsoft/mai-transcribe-2.5', 'openai/gpt-transcribe']);
  assert.equal(writer.load(ctx, 'n1').json.fallbackUsed, 'openai/gpt-transcribe');
  assert.match(why[1], /now with gpt-transcribe/);
});

test('aFailureKeepsTheSoundAndIsSaid', async (t) => {
  let fails = true;
  const ctx = app(t, {
    transcribe: async () => {
      if (fails) throw new Error('Your credit is used up.');
      return { text: 'There.', cost: 0.001 };
    },
  });
  record(ctx, 'n1');
  writer.write(ctx, 'n1');
  await settled(ctx, 'n1');
  let n = writer.load(ctx, 'n1').json;
  assert.equal(n.status, 'needs attention');
  assert.equal(n.transcribeFailed, 'Your credit is used up.');
  assert.equal(fs.existsSync(writer.recording(ctx, 'n1')), true);
  assert.deepEqual(ctx.of('problem').map((p) => [p.id, p.title]), [['n1', "What you said isn't written down"]]);
  assert.equal(outbox.failuresWaiting(ctx), 1);
  fails = false;
  writer.write(ctx, 'n1');
  await settled(ctx, 'n1');
  n = writer.load(ctx, 'n1').json;
  assert.equal(n.status, 'complete');
  assert.equal(n.transcribeFailed, undefined);
  assert.ok(ctx.of('resolved').includes('n1'));
  assert.ok(outbox.failures(ctx)[0].resolved > 0);
});

test('silenceAndATapAreNotSent', async (t) => {
  let asked = 0;
  const ctx = app(t, { transcribe: async () => (asked++, { text: 'x', cost: null }) });
  record(ctx, 'quiet', Buffer.alloc(3 * SECOND), { input: 'Headset' });
  record(ctx, 'tap', sound(0.05));
  for (const id of ['quiet', 'tap']) {
    writer.write(ctx, id);
    await settled(ctx, id);
    assert.equal(writer.load(ctx, id).json.status, 'no speech');
  }
  assert.equal(asked, 0);
  assert.match(writer.load(ctx, 'quiet').json.silent, /Only silence \(Headset\)/);
  assert.equal(writer.load(ctx, 'tap').json.silent, undefined);
  assert.deepEqual(ctx.of('problem').map((p) => p.id), ['quiet']);
});

test('aChoiceMadeMeanwhileIsKept', async (t) => {
  const gate = deferred();
  const ctx = app(t, { transcribe: () => gate.promise });
  record(ctx, 'n1');
  writer.write(ctx, 'n1');
  await waitFor(() => writer.load(ctx, 'n1').json.unconfirmed === 1);
  writer.update(ctx, 'n1', (e) => (e.json.chatAsk = { to: 0 }));
  gate.resolve({ text: 'Said', cost: null });
  await settled(ctx, 'n1');
  assert.deepEqual(writer.load(ctx, 'n1').json.chatAsk, { to: 0 });
  assert.equal(writer.load(ctx, 'n1').text(), 'Said');
});

test('quittingLeavesItToGoOnWithAtTheNextStart', async (t) => {
  let ctl;
  const ctx = app(t, { transcribe: (wav, m, w, control) => ((ctl = control), new Promise((_, no) => control.killed.signal.addEventListener('abort', () => no(new Error('aborted'))))) });
  record(ctx, 'n1');
  writer.write(ctx, 'n1');
  await waitFor(() => ctl);
  await writer.stop(ctx);
  assert.equal(writer.load(ctx, 'n1').json.status, 'pending');
  assert.equal(outbox.failuresWaiting(ctx), 0, 'no failure');
  assert.deepEqual(writer.markOrphans(ctx), ['n1']);
  assert.equal(writer.load(ctx, 'n1').json.status, 'needs attention');
});

test('stopTryingKeepsItAndDiscardThrowsItAway', async (t) => {
  const ctx = app(t, { transcribe: async () => { throw new Busy(429, 'HTTP 429', 0); } });
  ctx.hub = { written: () => true, writing: () => (ctx.again = true) };
  record(ctx, 'n1');
  writer.write(ctx, 'n1');
  await waitFor(() => ctx.again);
  writer.stopTrying(ctx, 'n1');
  await settled(ctx, 'n1');
  assert.equal(writer.load(ctx, 'n1').json.status, 'needs attention');
  assert.equal(outbox.failuresWaiting(ctx), 0, 'that was you');
  assert.equal(fs.existsSync(writer.recording(ctx, 'n1')), true);
  writer.discard(ctx, 'n1');
  assert.equal(writer.load(ctx, 'n1').json.status, 'audio discarded');
  assert.equal(fs.existsSync(writer.recording(ctx, 'n1')), false);
});

test('aRedoIsAnotherVersionAndAFailedOneChangesNothing', async (t) => {
  let fails = false;
  const ctx = app(t, { transcribe: async (w, model) => { if (fails) throw new Error('No.'); return { text: 'by ' + model, cost: null }; } });
  record(ctx, 'n1');
  writer.write(ctx, 'n1');
  await settled(ctx, 'n1');
  const id = writer.redo(ctx, 'n1', 'openai/gpt-transcribe');
  await settled(ctx, id);
  assert.equal(writer.load(ctx, id).text(), 'by openai/gpt-transcribe');
  assert.equal(writer.load(ctx, id).json.preferred, true);
  assert.equal(writer.versions(ctx, 'n1').length, 2);
  fails = true;
  const no = writer.redo(ctx, 'n1', 'openai/gpt-transcribe');
  await settled(ctx, no);
  assert.equal(writer.load(ctx, no).json.status, 'redo failed');
  assert.equal(fs.existsSync(writer.recording(ctx, no)), false);
  assert.ok(ctx.archive.get('n1'));
});

test('aRetryGoesOnToTheAssistantItWasMeantFor', async (t) => {
  const s = await linkServer();
  t.after(() => s.close());
  const ctx = app(t, { transcribe: async () => ({ text: 'Water the plants.', cost: null }) });
  await links.connect(ctx, 0, s.link());
  record(ctx, 'n1', sound(1), { created: Date.now() });
  writer.update(ctx, 'n1', (e) => flow.wantSent(e.json, 0, Date.now()));
  writer.write(ctx, 'n1');
  await s.until('said Water the plants.');
  await waitFor(() => flow.sent(writer.load(ctx, 'n1').json));
  assert.equal(s.of('said').length, 1);
});

test('oneThatCantBeReachedKeepsWhyAndGoesLaterAsTheSameMessage', async (t) => {
  const s = await linkServer();
  t.after(() => s.close());
  const ctx = app(t);
  await links.connect(ctx, 0, s.link());
  links.TIMES.WAIT_MS = 300;
  t.after(() => (links.TIMES.WAIT_MS = 60_000));
  s.down = true;
  s.cut();
  const e = HistoryEntry.create('n1', '', 1);
  Object.assign(e.json, { text: 'Hi', original: 'Hi', status: 'complete' });
  writer.save(ctx, e);
  const why = await writer.sendNote(ctx, 'n1');
  assert.match(why, /^No connection: /);
  const n = writer.load(ctx, 'n1').json;
  assert.equal(n.chiefQueued, true);
  assert.equal(outbox.failuresWaiting(ctx), 1);
  s.down = false;
  links.networkChanged(ctx);
  await waitFor(async () => (await writer.sendNote(ctx, 'n1', -1, 'NOW')) === null, 15_000);
  assert.deepEqual(s.of('said').map((f) => f.id), [n.chiefRequest]);
});

test('aNoteWithoutALinkSaysSo', async (t) => {
  const ctx = app(t);
  const e = HistoryEntry.create('n1', '', 1);
  Object.assign(e.json, { text: 'Hi', original: 'Hi', status: 'complete' });
  writer.save(ctx, e);
  assert.match(await writer.sendNote(ctx, 'n1'), /isn't set up: see Assistants/);
});

test('errorsInWordsThatSayWhatToDo', () => {
  const f = (x) => writer.withDetail(writer.friendly(x), x);
  assert.equal(f(new Error('Plain words.')), 'Plain words.');
  assert.match(f(Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })), /Check available storage, then retry\. \(ENOSPC: no space/);
  assert.match(f(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })), /^The connection to OpenRouter was lost.*\(connection reset/);
  assert.match(f(new TypeError('x is not a function')), /^Could not complete this action.*\(x is not a function\)$/);
});

test('aRecordingWithNothingInIt', (t) => {
  const { nothingRecorded } = require('../src/core/writer');
  const { BYTES_PER_SECOND } = require('../src/core/audio-files');
  const dir = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'dd-nothing-'));
  t.after(() => require('fs').rmSync(dir, { recursive: true, force: true }));
  const pcm = (seconds, value) => {
    const f = require('path').join(dir, 'a.pcm');
    require('fs').writeFileSync(f, Buffer.alloc(Math.floor(seconds * BYTES_PER_SECOND) & ~1, Buffer.from([0, value])));
    return f;
  };
  assert.ok(nothingRecorded(pcm(0, 0)));
  assert.ok(nothingRecorded(pcm(0.05, 20)));
  assert.ok(!nothingRecorded(pcm(0.2, 20)), 'a clipped Ja');
  assert.ok(nothingRecorded(pcm(0.9, 0)));
  // A short word, and a longer silence (said as such, with the microphone's name): not this.
  assert.ok(!nothingRecorded(pcm(0.5, 20)));
  assert.ok(!nothingRecorded(pcm(2, 0)));
  // Gone is not empty.
  assert.ok(!nothingRecorded(require('path').join(dir, 'gone.pcm')));
});
