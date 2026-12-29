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
  return { prefs: { get: (k, d) => prefs[k] || d }, vault: { get: (k) => vault[k] || null }, cloud: { on: () => cloud } };
};
const both = (c, translating = false) => [access.which(c, translating), access.backup(c, translating)];

test('inworldTakesOverByItself', () => {
  assert.deepEqual(both(ctx()), [SONIOX, INWORLD]);
  assert.deepEqual(both(ctx({ service: MAI })), [MAI, SONIOX]);
  assert.deepEqual(both(ctx({ keys: ['openrouter'] })), [SCRIBE, INWORLD]);
  assert.deepEqual(both(ctx({ keys: ['soniox'] })), [SONIOX, ''], 'no key for another');
});

test('whatIsChosenCounts', () => {
  assert.deepEqual(both(ctx({ service: INWORLD })), [INWORLD, SONIOX]);
  assert.deepEqual(both(ctx({ service: INWORLD, keys: ['openrouter'] })), [INWORLD, SCRIBE]);
  assert.deepEqual(both(ctx({ backup: SCRIBE })), [SONIOX, SCRIBE]);
  assert.deepEqual(both(ctx({ backup: MAI })), [SONIOX, MAI]);
  assert.deepEqual(both(ctx({ backup: 'none' })), [SONIOX, '']);
  assert.deepEqual(both(ctx({ service: SCRIBE, backup: SCRIBE })), [SCRIBE, SONIOX], 'not itself');
});

test('translatingNeedsOneThatTellsLanguages', () => {
  assert.deepEqual(both(ctx({ service: INWORLD }), true), [SONIOX, SCRIBE]);
  assert.deepEqual(both(ctx({ service: INWORLD, keys: ['openrouter'] }), true), [SCRIBE, '']);
  assert.deepEqual(both(ctx({ backup: INWORLD }), true), [SONIOX, SCRIBE]);
});

test('theCloudHasItsOwn', () => {
  assert.deepEqual(both(ctx({ service: INWORLD, cloud: true })), [SONIOX, '']);
  assert.deepEqual(both(ctx({ service: SCRIBE, cloud: true })), [SCRIBE, '']);
});
