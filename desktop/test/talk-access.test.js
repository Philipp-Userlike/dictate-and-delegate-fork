'use strict';
// Which live service is used and which takes over, by the settings and the keys (TalkAccess.java has no test: it needs Android).
const test = require('node:test');
const assert = require('node:assert/strict');
const access = require('../src/core/talk-access');
const openrouter = require('../src/core/openrouter');

const { SONIOX, SCRIBE, MAI, INWORLD } = access;
const ctx = ({ service = '', backup = '', keys = ['soniox', 'openrouter', 'vercel'], cloud = false } = {}) => {
  const prefs = { [access.SERVICE]: service, [access.BACKUP]: backup };
  const vault = { [access.SONIOX_KEY]: keys.includes('soniox') && 's', [access.VERCEL_KEY]: keys.includes('vercel') && 'v', [openrouter.KEY]: keys.includes('openrouter') && 'o' };
  return { prefs: { get: (k, d) => prefs[k] || d, set: (k, v) => void (prefs[k] = v) }, vault: { get: (k) => vault[k] || null }, cloud: { on: () => cloud } };
};
const all = (c, translating = false) => [access.which(c, translating), ...access.backups(c, translating)];

test('allWithAKeyTakeOverOneAfterTheOther', () => {
  assert.deepEqual(all(ctx()), [SONIOX, INWORLD, SCRIBE, MAI], 'the dearest last');
  assert.deepEqual(all(ctx({ service: MAI })), [MAI, SONIOX, INWORLD, SCRIBE]);
  assert.deepEqual(all(ctx({ keys: ['openrouter'] })), [SCRIBE, INWORLD]);
  assert.deepEqual(all(ctx({ keys: ['soniox'] })), [SONIOX], 'no key for another');
});

test('theOrderThatWasSetCounts', () => {
  assert.deepEqual(all(ctx({ backup: 'scribe,mai,-inworld,soniox' })), [SONIOX, SCRIBE, MAI]);
  assert.deepEqual(all(ctx({ backup: 'mai' })), [SONIOX, MAI, INWORLD, SCRIBE], 'the others after it');
  assert.deepEqual(all(ctx({ backup: '-soniox,-inworld,-scribe,-mai' })), [SONIOX], 'none');
  assert.deepEqual(all(ctx({ backup: 'gone,,scribe,-scribe' })), [SONIOX, SCRIBE, INWORLD, MAI], 'nonsense changes nothing');
});

test('oneIsMovedUpPastTheOneShownAboveIt', () => {
  const c = ctx({ service: INWORLD, keys: ['openrouter', 'vercel'] }); // Soniox, without a key, isn't in the list.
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

test('theCloudHasItsOwn', () => {
  assert.deepEqual(all(ctx({ service: INWORLD, cloud: true })), [SONIOX]);
  assert.deepEqual(all(ctx({ service: SCRIBE, cloud: true })), [SCRIBE]);
});
