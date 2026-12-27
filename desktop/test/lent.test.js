'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Lent } = require('../src/platform/lent');
const { sleep } = require('../src/core/util');

/** A clipboard with a counter, as Windows has one. */
function board(there = 'before') {
  const b = { there, n: 0 };
  b.set = (v) => ((b.there = v), ++b.n);
  return Object.assign(b, { take: () => b.there, put: (t) => b.set(t), ours: (n) => n === b.n, back: (v) => b.set(v) });
}

test('what was copied before comes back after a while, not while a program may still read', async () => {
  const b = board(), lent = new Lent(b, { ms: 80 });
  await lent.lend('text');
  lent.pressed();
  await sleep(40);
  assert.equal(b.there, 'text');
  await sleep(80);
  assert.equal(b.there, 'before');
});

test('what somebody copied meanwhile stays', async () => {
  const b = board(), said = [], lent = new Lent(b, { ms: 20 });
  await lent.lend('text', (l) => said.push(l));
  lent.pressed();
  b.set('copied by you');
  await sleep(50);
  assert.equal(b.there, 'copied by you');
  assert.match(said[0], /changed meanwhile/);
});

test('a second paste gives the first one time, and what was there first comes back', async () => {
  const b = board(), lent = new Lent(b, { ms: 1500 });
  await lent.lend('one');
  lent.pressed();
  const since = Date.now();
  await lent.lend('two');
  assert.ok(Date.now() - since >= 990);
  lent.pressed();
  await sleep(600);
  assert.equal(b.there, 'two');
  await lent.back();
  assert.equal(b.there, 'before');
});

test('a text that was copied for you is not taken away again', async () => {
  const b = board(), lent = new Lent(b, { ms: 20 });
  await lent.lend('text');
  lent.pressed();
  lent.keep();
  await sleep(50);
  assert.equal(b.there, 'text');
});

test("a clipboard that can't be read is said, and the text goes on it all the same", async () => {
  const said = [], b = { ...board(), take: () => { throw new Error('held') } }, lent = new Lent(b, { ms: 20 });
  b.put = (t) => ((b.there = t), 1);
  await lent.lend('text', (l) => said.push(l));
  assert.equal(b.there, 'text');
  assert.match(said[0], /couldn't read the clipboard \(held\)/);
});

test('a program that hangs still finds the text once it answers again', async () => {
  const b = board(), lent = new Lent(b, { ms: 30 });
  let busy = true;
  b.busy = () => busy;
  await lent.lend('text');
  lent.pressed();
  await sleep(140);
  assert.equal(b.there, 'text');
  busy = false;
  await sleep(80);
  assert.equal(b.there, 'before');
});
