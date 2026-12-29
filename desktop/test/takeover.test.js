'use strict';
// Port of TakeoverTest.java: which live service writes when one doesn't work.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Takeover } = require('../src/core/takeover');

const KEYS = { soniox: 'a', inworld: 'b', scribe: 'b' };
const who = (...both) => new Takeover(() => both, () => false, (s) => KEYS[s]);

test('aRefusedServiceIsReplacedAtOnceAndForGood', () => {
  const t = who('soniox', 'inworld');
  assert.equal(t.next(), 'soniox');
  assert.equal(t.standIn(), null);
  assert.ok(t.instead('service_no_credit', 'x', true, 0));
  assert.equal(t.next(), 'inworld');
  assert.deepEqual(t.standIn(), { chosen: 'soniox', now: 'inworld', code: 'service_no_credit', detail: 'x' });
  // A connection that breaks later doesn't bring the refused one back.
  assert.ok(!t.instead('offline', 'x', false, 3));
  assert.equal(t.next(), 'inworld');
  // Both refused: nothing takes over any more, until it is tried from the start.
  assert.ok(!t.instead('key_refused', 'x', true, 0));
  t.fresh();
  assert.equal(t.next(), 'soniox');
  assert.equal(t.standIn(), null);
});

test('aServiceThatKeepsFailingTakesTurnsWithTheOther', () => {
  const t = who('soniox', 'inworld');
  t.next();
  assert.ok(!t.instead('provider_down', 'x', false, 1));
  assert.ok(!t.instead('provider_down', 'x', false, 2));
  assert.ok(t.instead('provider_down', 'x', false, 3));
  assert.equal(t.next(), 'inworld');
  assert.ok(t.instead('offline', 'x', false, 4));
  assert.equal(t.next(), 'soniox');
  assert.equal(t.standIn(), null);
  // The one that takes over says no for good: it stays with the chosen one.
  t.instead('offline', 'x', false, 5);
  t.next();
  assert.ok(t.instead('provider_refused', 'x', true, 0));
  assert.equal(t.next(), 'soniox');
  assert.ok(!t.instead('offline', 'x', false, 9));
});

test('theSameKeyIsRefusedForBoth', () => {
  let t = who('scribe', 'inworld');
  t.next();
  assert.ok(!t.instead('key_limit', 'x', true, 0));
  assert.ok(!t.instead('credit_held', 'x', false, 1), 'the credit is set aside for both');
  t = who('scribe', 'inworld');
  t.next();
  assert.ok(!t.instead('credit_held', 'x', false, 9), 'however often');
  t = who('scribe', 'inworld');
  t.next();
  assert.ok(t.instead('provider_refused', 'x', true, 0), 'that was about the service');
  assert.equal(t.next(), 'inworld');
});

test('creditThatIsSetAsideDoesntHoldUpAnotherKey', () => {
  const t = who('scribe', 'soniox');
  t.next();
  assert.ok(t.instead('credit_held', 'x', false, 1));
  assert.equal(t.next(), 'soniox');
});

test('withoutABackupNothingTakesOver', () => {
  const t = who('soniox');
  t.next();
  assert.ok(!t.instead('service_no_credit', 'x', true, 0));
  assert.ok(!t.instead('offline', 'x', false, 7));
  assert.equal(t.next(), 'soniox');
  assert.equal(t.standIn(), null);
});

test('bothSayWhyTheyRefused', () => {
  const t = who('inworld', 'soniox');
  t.next();
  assert.ok(t.instead('key_refused', 'x', true, 0));
  t.next();
  assert.ok(!t.instead('service_no_credit', 'y', true, 0));
  assert.deepEqual(t.refusals(), [
    { service: 'inworld', code: 'key_refused', detail: 'x' },
    { service: 'soniox', code: 'service_no_credit', detail: 'y' },
  ]);
});

test('translatingBeginsWithItsOwnChosenOne', () => {
  let translating = false;
  const t = new Takeover((tr) => (tr ? ['soniox', 'scribe'] : ['mai', 'soniox']), () => translating, (s) => s);
  t.next();
  assert.ok(t.instead('offline', 'x', false, 3));
  assert.equal(t.next(), 'soniox');
  translating = true;
  assert.equal(t.next(), 'soniox');
  assert.equal(t.standIn(), null);
});

test('aSettingChangedMeanwhileCountsFromTheNextStart', () => {
  let both = ['soniox', 'inworld'];
  const t = new Takeover(() => both, () => false, (s) => s);
  both = ['mai'];
  assert.equal(t.next(), 'soniox');
  t.fresh();
  assert.equal(t.next(), 'mai');
});

test('translatingSwitchedOnWhileItFailsBlamesNobodyElse', () => {
  let translating = false;
  const t = new Takeover((tr) => (tr ? ['soniox', 'scribe'] : ['mai', 'soniox']), () => translating, (s) => s);
  t.next();
  translating = true;
  assert.ok(t.instead('offline', 'x', false, 3));
  assert.equal(t.next(), 'soniox');
});
