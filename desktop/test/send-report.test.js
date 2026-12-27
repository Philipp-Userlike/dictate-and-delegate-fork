'use strict';
// Send report on a recording: it reaches the assistant's side, or waits until it can.
const test = require('node:test');
const assert = require('node:assert/strict');
const links = require('../src/core/link');
const writer = require('../src/core/writer');
const outbox = require('../src/core/outbox');
const { HistoryEntry } = require('../src/core/history-entry');
const { Templates } = require('../src/core/templates');
const { createMethods } = require('../src/main/api');
const { app } = require('./support/app');
const { linkServer } = require('./support/link-server');

async function setUp(t, accepts) {
  const s = Object.assign(await linkServer(), accepts && { accepts });
  t.after(() => s.close());
  const ctx = app(t, { hub: { now: null, knows: () => false, connection() {}, filling: () => null, trouble: () => '' }, platform: { system: 'Linux' }, flavor: { name: 'Dictate & Delegate' } });
  ctx.templates = new Templates({ prefs: ctx.prefs });
  await links.connect(ctx, 0, s.link());
  const e = HistoryEntry.create('n1234567-1', '', 1);
  Object.assign(e.json, { status: 'needs attention', transcribeFailed: 'the model was busy', text: 'Private words' });
  writer.save(ctx, e);
  return { s, ctx, api: createMethods(ctx, { updater: () => null }) };
}

test('itReachesTheAssistantWithoutWhatWasSaid', async (t) => {
  const { s, ctx, api } = await setUp(t);
  assert.equal(await api.sendReport('n1234567-1'), 'Sent to Ada.');
  const [report] = s.of('report');
  assert.match(report.text, /the model was busy/);
  assert.ok(!report.text.includes('Private words'));
  assert.equal(outbox.asked(ctx), false);
});

test('oneThatIsRefusedForNowWaits', async (t) => {
  const { s, ctx, api } = await setUp(t);
  Object.assign(s, { refuse: (f) => (f.t === 'report' ? 'not now' : null) });
  assert.match(await api.sendReport('n1234567-1'), /goes by itself once it can/);
  assert.equal(outbox.asked(ctx), true);
  s.refuse = () => null;
  assert.equal(await outbox.flush(ctx, outbox.ALL), true);
  assert.equal(s.of('report').length, 1);
});

test('anAssistantThatTakesNoneIsSaid', async (t) => {
  const { api } = await setUp(t, ['files']);
  await assert.rejects(api.sendReport('n1234567-1'), /Ada doesn't take reports/);
});
