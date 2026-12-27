'use strict';
// What a month cost and what a recording cost, as the pages show it.

const test = require('node:test');
const assert = require('node:assert/strict');
const { HistoryEntry } = require('../src/core/history-entry');
const costs = require('../src/core/costs');
const { sameAccelerator } = require('../src/core/settings-file');
const { app } = require('./support/app');

const entry = (json) => new HistoryEntry({ requests: 1, status: 'complete', ...json });
const at = (y, m, d, h = 12) => new Date(y, m, d, h).getTime();
const ago = (days) => costs.dayStart(Date.now()) - days * 86_400_000 + 3600_000;
const names = { speech: (id) => 'speech ' + id, text: (id) => 'text ' + id, voice: (id) => 'voice ' + id };

test('aMonthCountsWhatWasStartedInItAndARedoneRecordingsTimeOnce', (t) => {
  const ctx = app(t), start = costs.monthStart(1);
  const u = costs.usage(ctx, [
    entry({ id: 'a', created: start + 5, model: 'm', duration: 60, knownCost: '0.002' }),
    entry({ id: 'a2', recordingId: 'a', created: start + 9, model: 'n', duration: 60, knownCost: '0.003' }),
    entry({ id: 'b', created: start - 5, model: 'm', duration: 600, knownCost: '1' }),
    entry({ id: 'c', created: costs.monthStart(0) + 1, model: 'm', duration: 600, knownCost: '1' }),
  ], 1, names);
  assert.equal(u.paid, '$0.0050');
  assert.equal(u.recorded, '1 min');
  assert.equal(u.recordings, '1');
});

test('aMonthIsSplitByWhatItWasSpentOnAndCreditStaysApart', (t) => {
  const ctx = app(t);
  const u = costs.usage(ctx, [entry({ id: 'n1', created: Date.now(), model: 'mai', duration: 30, knownCost: '0.00107', textModel: 'sonnet', textCost: '0.000323', jevCost: '0.00002', voiceModel: 'kokoro', voiceCost: '0.0001', anthropicCost: '0.004' })], 0, names);
  const by = Object.fromEntries(u.byModel.map((m) => [m.name, m.value]));
  assert.equal(by['speech mai'], '30 s · $0.0006'); // 0.00107 − text − Jev − voice
  assert.equal(by['text sonnet'], '$0.0003');
  assert.equal(by.Jev, '$0.0000');
  assert.equal(by['Reading aloud · voice kokoro'], '$0.0001');
  assert.equal(u.paid, '$0.0011');
  assert.ok(u.credit.some((l) => /Anthropic/.test(l)), 'credit at Anthropic has its own line');
});

test('whatADeletedRecordingCostStaysInItsMonth', (t) => {
  const ctx = app(t);
  ctx.history.save(entry({ id: 'x1', created: Date.now(), model: 'm', duration: 60, knownCost: '0.002', text: 'secret' }));
  const before = costs.usage(ctx, ctx.history.all(), 0, names).paid;
  ctx.history.delete('x1');
  assert.equal(costs.usage(ctx, ctx.history.all(), 0, names).paid, before);
  assert.ok(!JSON.stringify(ctx.prefs.all()).includes('secret'), 'and nothing else of it');
});

test('theHomeCardHasTheLastFourteenDays', (t) => {
  const ctx = app(t);
  const m = costs.month(ctx, [entry({ id: 't', created: ago(0), duration: 30, knownCost: '0.01' }), entry({ id: 'y', created: ago(1), duration: 30, knownCost: '0.02' }), entry({ id: 'old', created: ago(20), duration: 30, knownCost: '0.5' })]);
  assert.deepEqual(m.bars.map((b) => b.value).filter(Boolean), [0.02, 0.01]);
  assert.equal(m.bars.length, 14);
  assert.match(m.bars.at(-1).title, /\$0\.0100$/);
});

test('monthStartGoesBackWithoutOverflow', () => {
  const now = at(2026, 2, 31, 10); // 31 March: February has no 31st.
  assert.equal(new Date(costs.monthStart(1, now)).getMonth(), 1);
  assert.equal(new Date(costs.monthStart(1, now)).getDate(), 1);
  assert.equal(new Date(costs.monthStart(-1, now)).getMonth(), 3);
});

test('moneyAndTimesReadAsOnAndroid', () => {
  assert.equal(costs.amount(0), '$0.00');
  assert.equal(costs.amount(0.0123), '$0.0123');
  assert.equal(costs.amount(7.137), '$7.14');
  assert.equal(costs.exact(0.000015), '$0.000015');
  assert.equal(costs.exact(0.0003), '$0.0003');
  assert.equal(costs.duration(42), '42 s');
  assert.equal(costs.duration(600), '10 min');
  assert.equal(costs.duration(3900), '1 h 5 min');
});

test('sameAcceleratorIgnoresModifierOrder', () => {
  assert.equal(sameAccelerator('Shift+Alt+Space', 'Alt+Shift+Space'), true);
  assert.equal(sameAccelerator('Cmd+Shift+D', 'Shift+Command+D'), true);
  assert.equal(sameAccelerator('Alt+Space', 'Alt+Shift+Space'), false);
  assert.equal(sameAccelerator('', ''), false);
});
