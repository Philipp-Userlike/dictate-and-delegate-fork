'use strict';
// Writing a recording down with the user's own Soniox key when OpenRouter can't, and trying again by itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const sonioxFile = require('../src/core/soniox-file');
const writer = require('../src/core/writer');
const flow = require('../src/core/note-flow');
const { Chat, Item } = require('../src/core/chat');
const { HistoryEntry } = require('../src/core/history-entry');
const { Control } = require('../src/core/exchange');
const { waitFor } = require('../src/core/util');
const { app } = require('./support/app');
const { hubOn } = require('./support/hub');

const SECOND = 32_000, DAY = 86_400_000;
sonioxFile.TIMES.ASK_MS = 5;

function sound(seconds) {
  const b = Buffer.alloc(Math.round(SECOND * seconds));
  for (let i = 0; i + 1 < b.length; i += 2) b.writeInt16LE((i / 2) % 40 < 20 ? 3000 : -3000, i);
  return b;
}

/** Soniox's file service: answers "said" on the second look. x.fail: { 'POST /v1/files': [402, 'why'] }; x.state: what a job comes to. */
async function soniox(t) {
  const x = { asked: [], fail: {}, state: 'completed', drop: 0, said: 'By Soniox.', files: new Set(), jobs: new Map(), bodies: [] };
  let n = 0;
  const server = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (d) => parts.push(d));
    req.on('end', () => {
      const body = Buffer.concat(parts), what = req.method + ' ' + req.url.replace(/[0-9a-f]{8}-\d+/, '*');
      x.asked.push(what);
      x.key = req.headers.authorization;
      const answer = (status, j) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(j ? JSON.stringify(j) : '');
      };
      if (x.trouble && x.trouble[what]-- > 0) return answer(503, { message: 'busy' });
      if (x.fail[what]) return answer(x.fail[what][0], { message: x.fail[what][1] });
      const id = (/[0-9a-f]{8}-\d+/.exec(req.url) || [])[0];
      if (what === 'POST /v1/files') {
        const made = 'aaaaaaaa-' + ++n;
        x.files.add(made);
        x.bodies.push(body);
        return answer(201, { id: made });
      }
      if (what === 'POST /v1/transcriptions') {
        const made = 'bbbbbbbb-' + ++n;
        x.jobs.set(made, 0);
        x.order = JSON.parse(body);
        return answer(201, { id: made, status: 'queued' });
      }
      if (what === 'GET /v1/transcriptions/*') {
        if (x.drop-- > 0) return req.socket.destroy();
        x.jobs.set(id, x.jobs.get(id) + 1);
        return answer(200, { id, status: x.jobs.get(id) < 2 ? 'processing' : x.state, error_message: x.state === 'error' ? 'the file is broken' : null });
      }
      if (what === 'GET /v1/transcriptions/*/transcript') return answer(200, { id, text: ' ' + x.said + ' ', tokens: [] });
      if (what === 'DELETE /v1/transcriptions/*') return x.jobs.delete(id), answer(204);
      if (what === 'DELETE /v1/files/*') return x.files.delete(id), answer(204);
      answer(404, { message: 'no such thing' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  process.env.DD_SONIOX_API = 'http://127.0.0.1:' + server.address().port;
  t.after(() => {
    delete process.env.DD_SONIOX_API;
    server.closeAllConnections();
    server.close();
  });
  return x;
}

const KEYS = { openrouterKey: 'k', sonioxKey: 's' };

function record(ctx, id, more = {}, pcm = sound(1)) {
  const e = HistoryEntry.create(id, 'microsoft/mai-transcribe-2.5', pcm.length / SECOND);
  Object.assign(e.json, more);
  writer.save(ctx, e);
  fs.mkdirSync(writer.recordings(ctx), { recursive: true });
  fs.writeFileSync(writer.recording(ctx, id), pcm);
  return e;
}

const settled = (ctx, id) => waitFor(() => !writer.transcribing(ctx, id));
const noCredit = async () => { throw new Error('Your credit is used up.'); };

test('sonioxWritesDownWhatOpenRouterCannot', async (t) => {
  const x = await soniox(t), why = [];
  const ctx = app(t, { vault: KEYS, transcribe: noCredit, hub: { written: () => true, writing: (id, w) => why.push(w) } });
  record(ctx, 'n1');
  writer.write(ctx, 'n1');
  await settled(ctx, 'n1');
  const { json } = writer.load(ctx, 'n1');
  assert.deepEqual([json.status, json.text, json.fallbackUsed], ['complete', 'By Soniox.', sonioxFile.MODEL]);
  assert.equal(json.knownCost, '0.00002778');
  assert.deepEqual(json.log.filter((l) => l.step === 'speech').map((l) => l.ok), [false, true], 'both tries are on the note');
  assert.match(why[0], /now with Soniox/, 'and it is said while it goes on');
  assert.equal(x.key, 'Bearer s');
  assert.equal(x.order.model, 'stt-async-v6');
  assert.ok(x.bodies[0].includes('fLaC'));
  assert.deepEqual([x.files.size, x.jobs.size], [0, 0], 'nothing stays there');
});

test('ofALongRecordingTheRestGoesToSonioxAtOnce', async (t) => {
  await soniox(t);
  let asked = 0;
  const ctx = app(t, { vault: KEYS, transcribe: () => (asked++, noCredit()), hub: { written: () => true, writing() {} } });
  record(ctx, 'n1', {}, sound(250));
  writer.write(ctx, 'n1');
  await waitFor(() => !writer.transcribing(ctx, 'n1'), 20_000);
  assert.equal(asked, 1);
  assert.match(writer.load(ctx, 'n1').text(), /^By Soniox\.\s+By Soniox\./);
});

test('whenBothFailBothReasonsAreSaidAndTheSoundStays', async (t) => {
  const x = await soniox(t), ctx = app(t, { vault: KEYS, transcribe: noCredit });
  const told = [];
  ctx.problem = (p) => told.push(p);
  x.fail['POST /v1/transcriptions'] = [402, 'Balance exhausted.'];
  record(ctx, 'n1');
  writer.write(ctx, 'n1');
  await settled(ctx, 'n1');
  const { json } = writer.load(ctx, 'n1');
  assert.equal(json.status, 'needs attention');
  assert.match(json.transcribeFailed, /credit is used up\. Soniox couldn't do it either: HTTP 402: Balance exhausted\./);
  assert.ok(fs.existsSync(writer.recording(ctx, 'n1')));
  assert.equal(x.files.size, 0);
  x.fail = {};
  x.state = 'error';
  writer.write(ctx, 'n1');
  await settled(ctx, 'n1');
  assert.match(writer.load(ctx, 'n1').json.transcribeFailed, /the file is broken/);
  assert.deepEqual([x.files.size, x.jobs.size], [0, 0]);
});

test('sonioxOnlyWithItsKeyAndNotSwitchedOff', async (t) => {
  const x = await soniox(t);
  const none = app(t), off = app(t, { vault: KEYS, prefs: { talkService: 'scribe', talkBackup: '-soniox' } }), on = app(t, { vault: KEYS, prefs: { talkService: 'scribe' } });
  assert.deepEqual([none, off, on].map((c) => sonioxFile.ready(c)), [false, false, true]);
  off.openRouter.transcribe = noCredit;
  record(off, 'n1');
  writer.write(off, 'n1');
  await settled(off, 'n1');
  assert.equal(writer.load(off, 'n1').json.transcribeFailed, 'Your credit is used up.');
  assert.deepEqual(x.asked, []);
});

test('stoppedWhileSonioxWorksItIsStoppedAndDeletedThere', async (t) => {
  const x = await soniox(t), ctx = app(t, { vault: KEYS }), control = new Control();
  x.state = 'processing';
  const going = sonioxFile.transcribe(ctx, sound(1), [], control);
  await waitFor(() => x.asked.includes('GET /v1/transcriptions/*'));
  control.kill();
  await assert.rejects(going, { name: 'Cancelled' });
  assert.equal(x.files.size, 0);
});

test('aStretchIsWrittenDownBySonioxToo', async (t) => {
  await soniox(t);
  const ctx = app(t, { vault: KEYS, transcribe: noCredit }), hub = hubOn(ctx);
  const e = HistoryEntry.create('r1', 'microsoft/mai-transcribe-2.5', 0), c = new Chat();
  c.add(new Item({ text: 'This was heard.', at: Date.now(), from: 0, to: 1000, open: true }));
  Object.assign(e.json, { status: 'recording', chat: c.json(), parts: 1, text: 'This was heard.' });
  ctx.history.save(e);
  fs.writeFileSync(hub.file('r1', 0), sound(4));
  hub.recover();
  await waitFor(() => !hub.working() && Chat.from(ctx.history.get('r1').json.chat).items.every((i) => i.who === 'ME'));
  assert.deepEqual(Chat.from(ctx.history.get('r1').json.chat).items.map((i) => i.text), ['This was heard.', 'By Soniox.']);
  const n = ctx.history.get('r1');
  assert.equal(n.json.fallbackUsed, sonioxFile.MODEL, 'it says who had the sound');
  assert.deepEqual(n.json.log.filter((l) => l.step === 'speech').map((l) => [l.target.split(' ')[0], !!l.ok]), [['microsoft/mai-transcribe-2.5', false], [sonioxFile.MODEL, true]]);
  assert.ok(n.sonioxCost() > 0 && n.speechCost() === 0, "its cost isn't the other model's");
});

// ------------------------------------------------------------------ again, by itself

const failed = (at, more = {}) => ({ status: 'needs attention', transcribeFailed: 'No connection.', speechTries: 1, speechLastTry: at, created: at - 5000, ...more });

test('whatFailedIsWrittenDownByItselfTheNewestFirstAndGoesNowhere', async (t) => {
  const order = [];
  const ctx = app(t, { transcribe: async () => ({ text: 'Late words.', cost: null }) }), hub = hubOn(ctx), told = hub.written.bind(hub);
  hub.written = (id, why) => (order.push(id), told(id, why));
  record(ctx, 'old', failed(Date.now() - 36 * DAY, { intent: { to: 'chief', assistant: 0, at: Date.now() - 36 * DAY } }));
  record(ctx, 'new', failed(Date.now() - DAY));
  fs.utimesSync(writer.recording(ctx, 'old'), new Date(0), new Date(0));
  hub.networkChanged();
  await waitFor(() => ['old', 'new'].every((id) => writer.load(ctx, id).json.status === 'complete'), 9000);
  assert.deepEqual(order, ['new', 'old']);
  const { json } = writer.load(ctx, 'old');
  assert.equal(flow.delivery(json, Date.now()), 'NEEDS_OK', 'an old one waits for your Send');
  assert.ok(json.log.some((l) => l.what === 'tried again by itself'));
});

test('itStopsAtAFailureAndWaitsLongerEachTime', async (t) => {
  let asked = 0;
  const ctx = app(t, { transcribe: () => (asked++, noCredit()) }), hub = hubOn(ctx), at = Date.now();
  record(ctx, 'n1', failed(at - DAY));
  record(ctx, 'n2', failed(at - DAY));
  hub.writeAgain();
  await waitFor(() => asked === 1 && !writer.busy(ctx));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(asked, 1, 'the other one waits too');
  assert.ok(hub.again, 'and is looked at again');
  clearTimeout(hub.again);
  const tried = ['n1', 'n2'].map((id) => writer.load(ctx, id).json).find((n) => n.speechTries === 2);
  assert.equal(flow.againAt(tried), tried.speechLastTry + 120_000);
  assert.deepEqual(ctx.told, [], 'that it failed once more is told nobody again');
});

test('onlyWhatFailedIsTriedAgain', () => {
  const n = failed(1_000_000);
  assert.equal(flow.againAt(n), 1_060_000);
  assert.equal(flow.againAt({ ...n, speechTries: 50 }), 1_000_000 + 6 * 3_600_000);
  for (const other of [{ status: 'complete' }, { stoppedAt: 5 }, { interrupted: true }, { speechTries: 0 }, { status: 'audio discarded' }]) assert.equal(flow.againAt({ ...n, ...other }), -1);
});

test('notWhileSomethingIsRecordedAndNotWithoutAKey', async (t) => {
  let asked = 0;
  const ctx = app(t, { transcribe: async () => (asked++, { text: 'x', cost: null }) }), hub = hubOn(ctx);
  record(ctx, 'n1', failed(Date.now() - DAY));
  hub.now = { id: 'r9' };
  hub.writeAgain();
  assert.ok(hub.again && asked === 0);
  hub.now = null;
  hub.openRouter.ready = () => false;
  hub.writeAgain();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([asked, writer.load(ctx, 'n1').json.speechTries], [0, 1]);
});

test('stopTryingIsNotGoneOnWithByItself', async (t) => {
  const ctx = app(t, { transcribe: (wav, m, w, control) => control.pause(60_000) });
  record(ctx, 'n1', failed(Date.now() - DAY));
  writer.write(ctx, 'n1');
  await waitFor(() => writer.transcribing(ctx, 'n1'));
  writer.stopTrying(ctx, 'n1');
  await settled(ctx, 'n1');
  assert.equal(flow.againAt(writer.load(ctx, 'n1').json), -1);
});

test('aTryThatWasCutOffIsTriedAgainByItself', async (t) => {
  const ctx = app(t, { transcribe: async () => ({ text: 'Late words.', cost: null }) }), hub = hubOn(ctx);
  record(ctx, 'n1', { ...failed(Date.now() - DAY), status: 'pending', transcribeFailed: undefined, speechBefore: 'No connection.' });
  record(ctx, 'n2', { status: 'pending', created: Date.now() - DAY });
  hub.writeOn();
  const [a, b] = ['n1', 'n2'].map((id) => writer.load(ctx, id).json);
  assert.deepEqual([a.transcribeFailed, a.speechTries], ['No connection.', 2], 'the reason stays');
  assert.deepEqual([b.transcribeFailed, b.speechTries], ['The app was closed before it was done.', 1]);
  assert.ok(flow.againAt(a) > Date.now() + 100_000 && flow.againAt(b) > Date.now() + 50_000);
  hub.networkAt = Date.now() + 1000;
  hub.writeAgain();
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(!writer.busy(ctx) && hub.again, 'it waits its time, also when the network changes');
  clearTimeout(hub.again);
  for (const id of ['n1', 'n2']) writer.update(ctx, id, (e) => (e.json.speechLastTry = Date.now() - DAY));
  hub.writeAgain();
  await waitFor(() => ['n1', 'n2'].every((id) => writer.load(ctx, id).json.status === 'complete'), 5000);
  assert.ok(!('speechBefore' in writer.load(ctx, 'n1').json));
});

test('whenTheNetworkIsBackItDoesNotWait', async (t) => {
  let asked = 0;
  const ctx = app(t, { transcribe: () => (asked++, noCredit()) }), hub = hubOn(ctx);
  record(ctx, 'n1', { ...failed(Date.now() - 1000), speechTries: 7 });
  hub.writeAgain();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(asked, 0);
  hub.networkAt = Date.now();
  hub.writeAgain();
  await waitFor(() => asked === 1 && !writer.busy(ctx));
  hub.writeAgain();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(asked, 1, 'once for each change');
  writer.update(ctx, 'n1', (e) => (e.json.speechLastTry = Date.now() + DAY));
  hub.tried.clear();
  hub.writeAgain();
  await waitFor(() => asked === 2, 2000); // The clock was set back.
  await waitFor(() => !writer.busy(ctx));
  clearTimeout(hub.again);
});

test('aFailureThatCannotBeSavedWaitsLongerEachTimeToo', async (t) => {
  let asked = 0;
  const ctx = app(t, { transcribe: () => (asked++, noCredit()) }), hub = hubOn(ctx);
  record(ctx, 'n1', failed(Date.now() - DAY));
  hub.tried.set('n1', { at: Date.now(), tries: 4 });
  hub.writeAgain();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(asked, 0);
  assert.ok(hub.again);
  clearTimeout(hub.again);
});

test('discardedDuringATryTheOthersStillGoOn', async (t) => {
  const ctx = app(t, { transcribe: (wav, m, w, control) => control.pause(60_000) }), hub = hubOn(ctx);
  record(ctx, 'n1', failed(Date.now() - DAY));
  record(ctx, 'n2', failed(Date.now() - DAY));
  hub.writeAgain();
  await waitFor(() => writer.busy(ctx));
  writer.discard(ctx, ['n1', 'n2'].find((id) => writer.transcribing(ctx, id)));
  await waitFor(() => !writer.busy(ctx));
  await waitFor(() => hub.again, 1000);
  clearTimeout(hub.again);
});

test('aStretchThatFailedIsLookedAtAgain', async (t) => {
  let asked = 0;
  const ctx = app(t, { transcribe: async () => (asked++ ? { text: 'Now.', cost: null } : noCredit()) }), hub = hubOn(ctx), waits = [], later = hub.later.bind(hub);
  hub.later = (ms, fn) => (ms === 60_000 ? (waits.push(ms), later(20, fn)) : later(ms, fn));
  const e = HistoryEntry.create('r1', 'microsoft/mai-transcribe-2.5', 0), c = new Chat();
  c.add(new Item({ text: 'This was heard.', at: Date.now(), from: 0, to: 1000, open: true }));
  Object.assign(e.json, { status: 'recording', chat: c.json(), parts: 1, text: 'This was heard.' });
  ctx.history.save(e);
  fs.writeFileSync(hub.file('r1', 0), sound(4));
  hub.recover();
  await waitFor(() => asked === 2 && !hub.working() && Chat.from(ctx.history.get('r1').json.chat).items.every((i) => i.who === 'ME'));
  assert.deepEqual(waits, [60_000]);
});

test('aLostLookOrdersNothingAnew', async (t) => {
  const x = await soniox(t), ctx = app(t, { vault: KEYS });
  x.drop = 1;
  x.trouble = { 'GET /v1/transcriptions/*': 2, 'GET /v1/transcriptions/*/transcript': 2 };
  assert.equal((await sonioxFile.transcribe(ctx, sound(1))).text, 'By Soniox.');
  assert.equal(x.asked.filter((a) => a === 'POST /v1/transcriptions').length, 1);
});

test('whatFailedDoesNotReadAsNoSpeechNorPromiseToGo', (t) => {
  const ctx = app(t), hub = hubOn(ctx), board = Object.create(require('../src/core/board').Board.prototype);
  record(ctx, 'n1', failed(Date.now() - DAY));
  record(ctx, 'n2', { status: 'no speech' });
  record(ctx, 'n3', { status: 'audio discarded' });
  assert.deepEqual(['n1', 'n2', 'n3'].map((id) => board.hint(hub.of(id))), ['No text yet', 'No speech recognized.', 'You discarded the audio; nothing was written down or sent.']);
  const at = Date.now(), n = { id: 'x', duration: 5, ...failed(at) };
  flow.wantAssistant(n, at);
  assert.match(flow.status(n, at, false, true, 'Ada').line, /It goes to Ada once it's written down\./);
  assert.match(flow.status(n, at + DAY, false, true, 'Ada').line, /Once it's written down it waits for your Send\./);
});

test('aTryThatCouldNotBeginIsNoTry', (t) => {
  const ctx = app(t), hub = hubOn(ctx), waits = [];
  record(ctx, 'n1', failed(Date.now() - DAY));
  let begun = 0;
  hub.writer.write = () => {
    begun++;
    throw new Error('not from the background');
  };
  hub.later = (ms) => (waits.push(ms), null);
  for (let i = 0; i < 4; i++) hub.writeAgain();
  assert.deepEqual([begun, waits], [4, [900_000, 900_000, 900_000, 900_000]]);
});

test('theClockSetBackAfterANetworkChangeIsNoLoop', async (t) => {
  let asked = 0;
  const ctx = app(t, { transcribe: () => (asked++, noCredit()) }), hub = hubOn(ctx);
  record(ctx, 'n1', { ...failed(Date.now() - 1000), speechTries: 7 });
  hub.networkAt = Date.now() + DAY;
  for (let i = 0; i < 4; i++) {
    hub.writeAgain();
    await new Promise((r) => setTimeout(r, 40));
    await waitFor(() => !writer.busy(ctx));
  }
  clearTimeout(hub.again);
  assert.equal(asked, 1);
});
