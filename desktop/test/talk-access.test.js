'use strict';
// Which live service is used and which takes over, by the settings and the keys (TalkAccess.java has no test: it needs Android).
const test = require('node:test');
const assert = require('node:assert/strict');
const access = require('../src/core/talk-access');
const openrouter = require('../src/core/openrouter');

const { SONIOX, SCRIBE, MAI, INWORLD, PIECES } = access;
const ctx = ({ service = '', backup = '', keys = ['soniox', 'openrouter', 'vercel'], cloud = false } = {}) => {
  const prefs = { [access.SERVICE]: service, [access.BACKUP]: backup };
  const vault = { [access.SONIOX_KEY]: keys.includes('soniox') && 's', [access.VERCEL_KEY]: keys.includes('vercel') && 'v', [openrouter.KEY]: keys.includes('openrouter') && 'o' };
  return { prefs: { get: (k, d) => prefs[k] || d, set: (k, v) => void (prefs[k] = v) }, vault: { get: (k) => vault[k] || null }, cloud: { on: () => cloud } };
};
const all = (c, translating = false) => [access.which(c, translating), ...access.backups(c, translating)];

test('allWithAKeyTakeOverOneAfterTheOther', () => {
  assert.deepEqual(all(ctx()), [SONIOX, INWORLD, SCRIBE, PIECES, MAI], 'the dearest last');
  assert.deepEqual(all(ctx({ service: MAI })), [MAI, SONIOX, INWORLD, SCRIBE, PIECES]);
  assert.deepEqual(all(ctx({ keys: ['openrouter'] })), [SCRIBE, INWORLD, PIECES]);
  assert.deepEqual(all(ctx({ keys: ['soniox'] })), [SONIOX], 'no key for another');
});

test('theOrderThatWasSetCounts', () => {
  assert.deepEqual(all(ctx({ backup: 'scribe,mai,-inworld,soniox' })), [SONIOX, SCRIBE, MAI, PIECES]);
  assert.deepEqual(all(ctx({ backup: 'mai' })), [SONIOX, MAI, INWORLD, SCRIBE, PIECES], 'the others after it');
  assert.deepEqual(all(ctx({ backup: '-soniox,-inworld,-scribe,-pieces,-mai' })), [SONIOX], 'none');
  assert.deepEqual(all(ctx({ backup: 'gone,,scribe,-scribe' })), [SONIOX, SCRIBE, INWORLD, PIECES, MAI], 'nonsense changes nothing');
});

test('oneIsMovedUpPastTheOneShownAboveIt', () => {
  const c = ctx({ service: INWORLD, backup: '-pieces', keys: ['openrouter', 'vercel'] }); // Soniox, without a key, isn't in the list.
  access.up(c, MAI);
  assert.deepEqual(all(c), [INWORLD, MAI, SCRIBE]);
  access.up(c, MAI);
  assert.deepEqual(all(c), [INWORLD, MAI, SCRIBE], 'it is the first');
  access.turn(c.prefs, MAI, false);
  assert.deepEqual(all(c), [INWORLD, SCRIBE]);
  access.turn(c.prefs, MAI, true);
  assert.deepEqual(all(c), [INWORLD, MAI, SCRIBE], 'its place is kept');
});

test('translatingNeedsOneThatTellsLanguages', () => {
  assert.deepEqual(all(ctx({ service: INWORLD }), true), [SONIOX, SCRIBE]);
  assert.deepEqual(all(ctx({ service: INWORLD, keys: ['openrouter'] }), true), [SCRIBE]);
});

test('inPiecesOtherVoicesAreLeftToOneThatTellsThemApart', () => {
  const c = ctx({ service: PIECES });
  assert.equal(access.which(c, false), PIECES);
  assert.ok(access.leavesVoices(c));
  assert.deepEqual(all(c, true), [SONIOX, SCRIBE]);
  assert.ok(!access.leavesVoices(ctx({ service: INWORLD })));
  assert.deepEqual(all(ctx({ service: PIECES, cloud: true })), [SONIOX], 'the cloud has no pieces');
});

test('theCloudHasItsOwn', () => {
  assert.deepEqual(all(ctx({ service: INWORLD, cloud: true })), [SONIOX]);
  assert.deepEqual(all(ctx({ service: SCRIBE, cloud: true })), [SCRIBE]);
});
