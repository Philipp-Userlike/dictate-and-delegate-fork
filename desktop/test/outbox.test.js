'use strict';
// Port of OutboxTest.java, and the queue itself on a real link.
const test = require('node:test');
const assert = require('node:assert/strict');
const O = require('../src/core/outbox');
const netLog = require('../src/core/net-log');
const flow = require('../src/core/note-flow');
const links = require('../src/core/link');
const writer = require('../src/core/writer');
const { HistoryEntry } = require('../src/core/history-entry');
const { waitFor } = require('../src/core/util');
const { app } = require('./support/app');
const { linkServer } = require('./support/link-server');

const T = new Date(2026, 9, 31, 16, 20, 0).getTime();
const { NONE, addFailure } = O;

test('whatWentAsDataLeavesTheReport', () => {
  const list = [];
  addFailure(list, 'recording:a', 'recording', 'x', 'y', NONE, 100);
  addFailure(list, 'chief:b', 'chief', 'x', 'y', 0, 100);
  addFailure(list, 'chief:c', 'chief', 'x', 'y', 1, 100); // The second assistant's: never part of the data.
  addFailure(list, 'asked:d', 'asked', 'x', 'y', 0, 100); // You tapped Send report.
  addFailure(list, 'chief:e', 'chief', 'x', 'y', 0, 300); // After the delivery.
  addFailure(list, 'recording:f', 'recording', 'x', 'y', NONE, 100); // Couldn't be written down as data.
  for (let i = 0; i < 5; i++) list[i][O.DATA] = true;
  assert.deepEqual(O.withoutDelivered(list, 200).map((f) => f.key), ['chief:c', 'asked:d', 'chief:e', 'recording:f']);
});

test('whatCantGoAsDataIsReported', () => {
  const list = [];
  addFailure(list, 'chief:a', 'chief', 'x', 'y', 0, 100);
  list[0][O.DATA] = true;
  assert.equal(O.toReport(list, true).length, 0);
  assert.equal(O.toReport(list, false).length, 1); // Data isn't taken any more.
  addFailure(list, 'recording:b', 'recording', 'x', 'y', NONE, 100); // Full disk: not written down as data.
  assert.deepEqual(O.toReport(list, true).map((f) => f.key), ['recording:b']);
  addFailure(list, 'asked:c', 'asked', 'x', 'y', 0, 100);
  assert.equal(O.toReport(list, true).length, 3); // You tapped Send report: all of it.
});

test('triesComeFurtherApartUpToAQuarterHour', () => {
  assert.deepEqual([0, 1, 2, 3, 6, 7, 50].map(O.delayMs), [0, 15_000, 30_000, 60_000, 600_000, 900_000, 900_000]);
});

test('failuresOfOneRequestBecomeOneEntry', () => {
  const list = [];
  addFailure(list, 'chief:abc', 'chief', 'Message, request abc', 'HTTP 502', T);
  addFailure(list, 'chief:abc', 'chief', 'Message, request abc', 'connect timeout', T + 30_000);
  addFailure(list, 'recording:s1', 'recording', 'Recording', 'no connection', T + 40_000);
  assert.equal(list.length, 2);
  assert.deepEqual(list[0], { key: 'chief:abc', kind: 'chief', what: 'Message, request abc', why: 'connect timeout', first: T, last: T + 30_000, count: 2 });
  O.resolve(list, 'chief:abc', T + 60_000);
  assert.equal(list[0].resolved, T + 60_000);
  // A new failure of a resolved request starts a new entry.
  addFailure(list, 'chief:abc', 'chief', 'Message, request abc', 'HTTP 503', T + 70_000);
  assert.equal(list.length, 3);
});

test('atMostTwentyFailuresAreKept', () => {
  const list = [];
  for (let i = 0; i < 25; i++) addFailure(list, 'k' + i, 'chief', 'n', 'w', T + i);
  assert.equal(list.length, O.FAILURES_MAX);
  assert.equal(list[0].key, 'k5');
});

test('theReportSaysWhatFailedWithTheLogAroundIt', () => {
  const list = [];
  addFailure(list, 'chief:k3x9qa', 'chief', 'Message, request k3x9qa', 'No connection.', T);
  addFailure(list, 'chief:k3x9qa', 'chief', 'Message, request k3x9qa', 'No connection.', T + 45_000);
  O.resolve(list, 'chief:k3x9qa', T + 90_000);
  const old = netLog.stamp(T - 10 * 60_000) + ' | link said | HTTP 200',
    near = netLog.stamp(T - 60_000) + ' | network now | mobile, v4+v6',
    bad = netLog.stamp(T) + ' | link said | req k3x9qa | GET assistant.example/v1/ws | HTTP 502 bad gateway | 120 ms';
  const text = O.report('Dictate & Delegate 2.0.0 (Linux 6)', list, [old, near, bad, ''].join('\n'), T + 90_000, 'Europe/Berlin');
  assert.ok(text.startsWith('Dictate & Delegate 2.0.0 (Linux 6): something went wrong, and this report got through now.'), text);
  assert.ok(text.includes('• Message, request k3x9qa: failed 2× from 16:20:00 to 16:20:45, went through at 16:21:30. Last error: No connection.'), text);
  assert.ok(text.includes('(2 lines;') && text.includes(near) && text.includes(bad) && !text.includes(old), text);
});

test('aSendReportTapIsSaidAsSuch', () => {
  const list = addFailure([], 'asked:1', 'asked', 'Recording (writing it down)', "it didn't finish: No connection to OpenRouter.", T);
  const text = O.report('D&D', list, '', T, 'Europe/Berlin');
  assert.ok(text.includes("• Recording (writing it down): Send report was tapped at 16:20:00: it didn't finish: No connection to OpenRouter."), text);
  assert.ok(text.includes('(no entries)'));
});

test('theExcerptKeepsTheLastLinesFromItsStart', () => {
  let log = 'not a line\n';
  for (let i = 0; i < 10; i++) log += netLog.stamp(T + i * 1000) + ' | x' + i + '\n';
  const lines = O.excerpt(log, T + 2000, 5);
  assert.deepEqual(lines.map((l) => l.slice(-2)), ['x5', 'x6', 'x7', 'x8', 'x9']);
});

test('aRequestStillRunningWhenTheExcerptStartsIsIn', () => {
  const hung = netLog.stamp(T) + ' | OpenRouter transcribe m | POST | x | connection reset | 900000 ms',
    done = netLog.stamp(T + 1000) + ' | Jev j | POST | x | HTTP 200 | 300 ms',
    event = netLog.stamp(T + 2000) + ' | network now | mobile';
  assert.deepEqual(O.excerpt([hung, done, event].join('\n'), T + 900_000 - 120_000, 10), [hung]);
});

test('theOtherAssistantsAddressStaysOut', () => {
  assert.equal(O.ownLines('a one.example/x\nb two.example/y\nc', ['two.example']), 'a one.example/x\nc');
});

// ------------------------------------------------------------------ the queue

const note = (ctx, id, more = {}) => {
  const e = HistoryEntry.create(id, '', 1);
  Object.assign(e.json, { text: id, original: id, status: 'complete' }, more);
  writer.save(ctx, e);
  return e;
};

test('whatWaitsGoesToItsOwnAssistantAndTheReportFollows', async (t) => {
  const a = await linkServer(), b = await linkServer(), ctx = app(t);
  t.after(() => (a.close(), b.close()));
  await links.connect(ctx, 0, a.link());
  await links.connect(ctx, 1, b.link());
  await waitFor(() => !O.busy(ctx)); // Connecting looked for what waits.
  const now = Date.now();
  note(ctx, 'one');
  note(ctx, 'two');
  writer.update(ctx, 'one', (e) => flow.wantSent(e.json, 0, now));
  writer.update(ctx, 'two', (e) => flow.wantSent(e.json, 1, now));
  O.failure(ctx, 'recording:x', 'recording', 'Recording (writing it down)', 'No.');
  assert.equal(await O.flush(ctx, true), true);
  assert.deepEqual(a.of('said').map((f) => f.text), ['one']);
  assert.deepEqual(b.of('said').map((f) => f.text), ['two']);
  assert.equal(a.of('report').length, 1);
  assert.equal(b.of('report').length, 0);
  assert.equal(O.failuresWaiting(ctx), 0);
});

test('oneThatStoppedGoingByItselfIsSaidOnce', async (t) => {
  const ctx = app(t);
  const long = Date.now() - 3600_000;
  note(ctx, 'n1', { created: long, intent: { to: 'chief', assistant: 0, at: long } });
  O.settle(ctx);
  O.settle(ctx);
  assert.equal(ctx.of('problem').length, 1);
  assert.match(ctx.of('problem')[0].title, /waits for you/);
});

test('whatYouLetGoIsNoFailureAnyMore', (t) => {
  const ctx = app(t);
  O.failure(ctx, 'recording:n1', 'recording', 'x', 'y');
  O.failure(ctx, 'chief:r-1234567', 'chief', 'x', 'y', null, 0);
  O.letGo(ctx, 'n1', { chiefRequest: 'r-1234567' });
  assert.equal(O.failuresWaiting(ctx), 0);
});

test('anAssistantThatIsRemovedTakesItsNotesAndFailuresAlong', async (t) => {
  const s = await linkServer(), ctx = app(t);
  t.after(() => s.close());
  await links.connect(ctx, 1, s.link());
  note(ctx, 'n1');
  writer.update(ctx, 'n1', (e) => flow.wantSent(e.json, 1, Date.now()));
  O.failure(ctx, 'chief:r-1234567', 'chief', 'x', 'y', null, 1);
  O.failure(ctx, 'recording:z', 'recording', 'x', 'y');
  await links.forget(ctx, 1);
  assert.deepEqual(O.failures(ctx).map((f) => f.key), ['recording:z']);
  assert.equal(O.waiting(ctx), false);
});

test('theFailuresKeptBy120AreRead', (t) => {
  const ctx = app(t, { prefs: { outboxFailures: [{ key: 'recording:a', kind: 'recording', what: 'x', why: 'y', first: 1, last: 1, count: 1, desk: true }] } });
  assert.deepEqual(O.failures(ctx), [{ key: 'recording:a', kind: 'recording', what: 'x', why: 'y', first: 1, last: 1, count: 1, asData: true }]);
});

test('aSoonerTryIsNotPutOff', async (t) => {
  const ctx = app(t);
  const s = await linkServer();
  t.after(() => s.close());
  await links.connect(ctx, 0, s.link());
  O.failure(ctx, 'recording:x', 'recording', 'x', 'y');
  O.schedule(ctx, 50);
  O.soon(ctx, 60_000);
  await waitFor(() => s.of('report').length === 1, 10_000);
});
