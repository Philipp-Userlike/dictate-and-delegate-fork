'use strict';
// Send everything: what goes along, waiting without a network, never twice, Cancel at any moment.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { Everything, steps, concerns, TECHNICAL, CALLS } = require('../src/core/everything');
const { wantSent } = require('../src/core/note-flow');
const { Chat, Item, NOBODY, BUILT_IN } = require('../src/core/chat');
const flac = require('../src/core/flac');
const { MemoryPrefs } = require('../src/core/store');
const { FileRefused: Refused } = require('../src/core/link-client');

const NOW = 1_797_900_000_000;

async function until(ok) {
  while (!ok()) await new Promise((r) => setTimeout(r, 1));
}

function make(t, over = {}) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dd-everything-')), 'waits');
  t.after(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));
  const x = { now: NOW, sent: [], fail: null, due: [], n: 0, dir, accepts: ['files', 'report'], at: ['https://one.example', 'https://two.example'], up: new Map() };
  x.state = new MemoryPrefs();
  x.options = {
    dir,
    state: x.state,
    link: (to) => ({
      at: () => x.at[to],
      configured: () => true,
      accepts: (what) => x.accepts.includes(what),
      who: () => 'Henry',
      upload: async (id, { name, data }) => {
        x.up.set(id, data);
        return { file: id, name };
      },
      send: async ({ t, id, text, files }) => {
        assert.equal(t, 'report');
        x.sent.push({ to, said: text, request: id, files: files.map((f) => ({ name: f.name, data: x.up.get(f.file) })) });
        if (x.gate) await x.gate;
        if (x.fail) throw new Error(x.fail);
        return x.report || {};
      },
    }),
    technical: () => 'the technical part',
    calls: () => 'you: hello',
    recording: async () => ({ id: 'abcdefgh-1234', bytes: 64000, read: async () => Buffer.alloc(64000, 1) }),
    requestId: () => 'req' + ++x.n,
    clock: () => x.now,
    timers: { setTimeout: (fn, ms) => (x.due.push({ fn, ms }), x.due.at(-1)), clearTimeout: (o) => (x.due = x.due.filter((d) => d !== o)) },
    ...over,
  };
  x.e = new Everything(x.options);
  return x;
}

test('onlyWhatWasTickedGoesAlong', async (t) => {
  const x = make(t);
  await x.e.prepare({ to: 0 });
  assert.equal(await x.e.send(true), null);
  assert.deepEqual(x.sent[0].files.map((f) => f.name), [TECHNICAL]);
  assert.equal(zlib.gunzipSync(x.sent[0].files[0].data).toString(), 'the technical part');
  assert.match(x.sent[0].said, /^\[app data\] I tapped "Send everything" in Dictate & Delegate/);
  assert.ok(!x.sent[0].said.includes('recording'));
  await x.e.prepare({ to: 0, calls: true, audio: true });
  await x.e.send(true);
  const files = x.sent[1].files;
  assert.deepEqual(files.map((f) => f.name), [CALLS, TECHNICAL, 'recording-abcdefgh.flac']);
  assert.deepEqual(files[2].data, flac.encode(Buffer.alloc(64000, 1)));
  assert.match(x.sent[1].said, /recording-abcdefgh\.flac \(00:02\): couldn't be written down/);
  assert.ok(!fs.existsSync(x.dir));
  assert.equal(x.e.line(), 'Sent just now.');
});

test('itGoesToTheAssistantYouChose', async (t) => {
  const parts = [];
  const x = make(t, { technical: (to) => (parts.push(to), 'the technical part') });
  x.fail = 'offline';
  await x.e.prepare({ to: 1 });
  await x.e.send(true);
  // The app was quit: the next run still knows whom it was for.
  x.fail = null;
  const later = new Everything(x.options);
  assert.equal(later.to(), 1);
  await later.send(true);
  assert.deepEqual(x.sent.map((s) => s.to), [1, 1]);
  assert.deepEqual(parts, [1]);
  // One for the other assistant, taken back: "Sent …" is still about the one that went.
  await later.prepare({ to: 0 });
  assert.equal(later.to(), 0);
  later.drop();
  assert.equal(later.to(), 1);
  assert.equal(later.line(), 'Sent just now.');
});

test('whatWaitsForARemovedAssistantIsNeverSent', async (t) => {
  const x = make(t);
  x.fail = 'offline';
  await x.e.prepare({ to: 1 });
  await x.e.send(true);
  x.e.forgetAssistant(0);
  assert.equal(x.e.waiting(), true);
  x.e.forgetAssistant(1);
  assert.equal(x.e.waiting(), false);
  assert.ok(!fs.existsSync(x.dir));
  x.fail = null;
  await x.e.prepare({ to: 1 });
  await x.e.send(true);
  assert.equal(x.e.line(), 'Sent just now.');
  x.e.forgetAssistant(1);
  assert.equal(x.e.line(), '');
});

test('anAssistantRemovedWhileItsReportIsMadeOrSentLeavesNothing', async (t) => {
  let made;
  const x = make(t, { recording: () => new Promise((r) => (made = () => r(null))) });
  const p = x.e.prepare({ to: 1, audio: true });
  x.e.forgetAssistant(1);
  made();
  await assert.rejects(p, /Cancelled/);
  assert.equal(x.e.waiting(), false);
  await x.e.prepare({ to: 1 });
  let open;
  x.gate = new Promise((r) => (open = r));
  const going = x.e.send(true);
  await until(() => x.sent.length > 0);
  x.e.forgetAssistant(1);
  open();
  assert.equal(await going, '');
  assert.equal(x.e.line(), '');
});

test('onlyACallWithTheOneItGoesToHoldsItUp', async (t) => {
  const asked = [];
  const x = make(t, { inCall: (a) => a === 0, recording: async (to) => (asked.push(to), null) });
  await x.e.offer(1);
  await x.e.prepare({ to: 1, audio: true });
  assert.equal(await x.e.send(), null);
  assert.ok(!x.sent[0].said.includes('in a call'));
  assert.deepEqual(asked, [1, 1]);
});

test('withoutANetworkItWaitsAndKeepsItsRequest', async (t) => {
  const x = make(t);
  x.fail = "service.example can't be reached.";
  await x.e.prepare({ to: 0 });
  assert.equal(await x.e.send(true), x.fail);
  assert.equal(x.e.line(), "Not sent yet: service.example can't be reached. It goes by itself when it can.");
  assert.deepEqual(x.due.map((d) => d.ms), [15_000]);
  await assert.rejects(x.e.prepare({ to: 0 }), /still on its way/);
  // The app was quit: another run finds it and sends the same request.
  x.fail = null;
  const later = new Everything(x.options);
  later.kick();
  await later.sending.done;
  assert.deepEqual(x.sent.map((s) => s.request), ['req1', 'req1']);
  assert.equal(later.waiting(), false);
  assert.equal(await later.send(true), '');
  assert.equal(x.sent.length, 2);
});

test('killedInTheMiddleOfASendCountsAsATry', async (t) => {
  const x = make(t);
  await x.e.prepare({ to: 0 });
  x.gate = new Promise(() => {}); // Killed here.
  x.e.send(true);
  await until(() => x.sent.length === 1);
  x.gate = null;
  await new Everything(x.options).send(true);
  assert.deepEqual(x.sent.map((s) => s.request), ['req1', 'req1']);
  assert.equal(x.state.get('sent', 0), NOW);
});

test('cancelledWhileItIsSentANewOneStillGoes', async (t) => {
  const x = make(t);
  await x.e.prepare({ to: 0 });
  let open;
  x.gate = new Promise((r) => (open = r));
  const first = x.e.send(true);
  await until(() => x.sent.length > 0);
  x.fail = 'gone';
  x.e.drop();
  assert.equal(x.e.line(), '');
  await x.e.prepare({ to: 0 });
  const second = x.e.send(true);
  open();
  assert.equal(await first, ''); // Cancelled: neither sent nor a failure.
  x.fail = null;
  assert.equal(await second, null);
  assert.deepEqual(x.sent.map((s) => s.request), ['req1', 'req2']);
});

test('cancelledWhileItIsPutTogetherNothingWaits', async (t) => {
  let open;
  const x = make(t, { recording: () => new Promise((r) => (open = () => r(null))) });
  const p = x.e.prepare({ to: 0, audio: true });
  x.e.forget();
  open();
  await assert.rejects(p, /Cancelled/);
  assert.equal(x.e.waiting(), false);
  assert.ok(!fs.existsSync(x.dir));
});

test('aFailureWhilePuttingItTogetherLeavesNothing', async (t) => {
  const x = make(t, { technical: () => { throw new Error('disk full'); } });
  await assert.rejects(x.e.prepare({ to: 0 }), /disk full/);
  assert.equal(x.e.waiting(), false);
  assert.ok(!fs.existsSync(x.dir));
});

test('aFileItDoesntTakeIsNamedAndTheRestGoes', async (t) => {
  const x = await make(t);
  x.report = { failed: [TECHNICAL + ' (HTTP 413)'] };
  await x.e.prepare({ to: 0 });
  assert.equal(await x.e.send(true), null);
  assert.equal(x.e.line(), `Sent just now. Couldn't go along: ${TECHNICAL} (HTTP 413)`);
});

test('aServiceThatTakesNoReportsIsSaid', async (t) => {
  const x = make(t);
  x.accepts = [];
  await x.e.prepare({ to: 0 });
  assert.equal(await x.e.send(true), "Henry doesn't take what an app sends about itself.");
  assert.equal(x.e.waiting(), true);
});

test('aClockSetBackWaitsAQuarterHourAtMost', async (t) => {
  const x = make(t);
  x.fail = 'offline';
  await x.e.prepare({ to: 0 });
  await x.e.send(true);
  x.now -= 30 * 86400_000;
  await x.e.send();
  assert.equal(x.sent.length, 1);
  assert.equal(x.due.at(-1).ms, 900_000);
});

test('aNotesStepsHoldNoText', () => {
  const s = steps({ id: 'a', status: 'complete', text: 'secret', raw: 'secret', chiefText: 'secret', title: 'secret', log: [{ at: 1, text: 'sent' }], processingMs: 5 });
  assert.ok(!s.includes('secret'));
  assert.deepEqual(JSON.parse(s), { id: 'a', processingMs: 5, status: 'complete', log: [{ at: 1, text: 'sent' }] });
});

test('aReportHasNoNoteOfAnotherAssistant', () => {
  const dictated = { id: 'a', status: 'needs attention' }, second = { id: 'b' }, old = { id: 'c', chiefThread: 't' }; // The last from before there were two.
  wantSent(second, 1, NOW);
  assert.deepEqual([dictated, second, old].map((n) => [concerns(n, 0), concerns(n, 1)]), [[true, true], [false, true], [true, false]]);
});

// A recording is a chat: whom it is for stands with its parts, also when nothing of it could be written down yet.
test('aReportHasNoChatWithAnotherAssistant', () => {
  const chat = (...to) => {
    const c = new Chat();
    for (const handedTo of to) c.add(new Item({ who: 'GAP', from: 0, to: 4000, handedTo }));
    return { id: 'a', status: 'needs attention', chat: JSON.parse(JSON.stringify(c.json())) };
  };
  const both = (n) => [concerns(n, 0), concerns(n, 1)];
  assert.deepEqual(both(chat(1)), [false, true]);
  assert.deepEqual(both(chat(0)), [true, false]);
  assert.deepEqual(both(chat(0, 1)), [false, false], 'some of it is for the other one');
  assert.deepEqual(both(chat(NOBODY)), [true, true]);
  assert.deepEqual(both(chat(BUILT_IN)), [true, true]);
  assert.deepEqual(both({ ...chat(NOBODY), chatAsk: { to: 1, request: 'r', at: 1 } }), [false, true], 'still to be handed over');
});

test('whatWaitsNeverGoesToAnotherAddress', async (t) => {
  const x = make(t);
  x.fail = 'offline';
  await x.e.prepare({ to: 1 });
  await x.e.send(true);
  assert.equal(x.sent.length, 1);
  x.fail = null;
  x.at[1] = 'https://new.example'; // Replaced, and the app was quit before it was told: nobody called forgetAssistant.
  const later = new Everything(x.options);
  assert.equal(await later.send(true), '');
  assert.equal(x.sent.length, 1);
  assert.equal(later.waiting(), false);
  assert.ok(!fs.existsSync(x.dir));
});

test('aLinkReplacedWhileAReportIsMadeDoesntGetIt', async (t) => {
  let made;
  const x = make(t, { recording: () => new Promise((r) => (made = () => r(null))) });
  const p = x.e.prepare({ to: 1, audio: true });
  x.at[1] = 'https://new.example';
  made();
  await p;
  assert.equal(await x.e.send(true), '');
  assert.equal(x.sent.length, 0);
});

test('oneThatWaitsFromAnOlderVersionStillGoes', async (t) => {
  const x = make(t);
  x.fail = 'offline';
  await x.e.prepare({ to: 0 });
  await x.e.send(true);
  x.state.remove('at');
  x.state.remove('to');
  x.fail = null;
  assert.equal(await new Everything(x.options).send(true), null);
});

test('aRecordingOverFiveMinutesIsNeitherReadNorHidden', async (t) => {
  let read = 0;
  const x = make(t, { recording: async () => ({ id: 'abcdefgh', bytes: 32000 * 301, read: async () => read++ }) });
  const o = await x.e.offer();
  assert.equal(o.recording, '');
  assert.match(o.stays, /\(05:01\) is longer than 5 minutes and stays here/);
  await x.e.prepare({ to: 0, audio: true });
  await x.e.send(true);
  assert.equal(read, 0);
  assert.equal(x.e.missing(), " Couldn't go along: a recording of 05:01");
});

test('anUnreadableRecordingIsSaidAndTheRestGoes', async (t) => {
  const gone = Object.assign(new Error('x'), { code: 'EACCES' });
  const x = make(t, { recording: async () => ({ id: 'abcdefgh', bytes: 32000, read: async () => { throw gone; } }) });
  await x.e.prepare({ to: 0, audio: true });
  assert.equal(await x.e.send(true), null);
  assert.match(x.sent[0].said, /couldn't be read \(EACCES/);
  assert.equal(x.e.missing(), " Couldn't go along: a recording of 00:01, it couldn't be read");
  const y = make(t, { recording: async () => { throw gone; } });
  assert.match((await y.e.offer()).stays, /can't be read and stays here/);
});

test('duringACallOnlyTheUserSends', async (t) => {
  let call = true;
  const x = make(t, { inCall: () => call });
  await x.e.prepare({ to: 0 });
  x.e.kick();
  await x.e.sending.done;
  assert.equal(x.sent.length, 0);
  assert.equal(x.due.at(-1).ms, 60_000);
  call = false;
  x.e.kick();
  await x.e.sending.done;
  assert.equal(x.sent.length, 1);
  call = true;
  await x.e.prepare({ to: 0 });
  assert.equal(await x.e.send(true), null); // Tapped.
});

test('everythingDeletedWhileOneIsSentLeavesNothing', async (t) => {
  const x = make(t);
  await x.e.prepare({ to: 0 });
  let open;
  x.gate = new Promise((r) => (open = r));
  const going = x.e.send(true);
  await until(() => x.sent.length > 0);
  x.e.forget();
  open();
  assert.equal(await going, '');
  assert.deepEqual(x.state.all(), {});
  assert.ok(!fs.existsSync(x.dir));
});
