'use strict';
// Port of CloudTest.java: links, addresses and what the server's codes mean (the updates are in updates.test.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { Cloud, parseLink, codeOf, fatal, words } = require('../src/core/cloud');
const { MemoryPrefs, MemoryVault } = require('../src/core/store');

const link = (text) => {
  const l = parseLink(text);
  return l && { host: l.host, invite: l.invite || '', code: l.code || '' };
};

test('links', () => {
  assert.deepEqual(link(' dictate-delegate-beta://cloud?host=cloud.example.org&invite=abc-1 '), { host: 'cloud.example.org', invite: 'abc-1', code: '' });
  assert.deepEqual(link('dictate-delegate-beta://cloud?host=Cloud.example.org&code=x_9'), { host: 'cloud.example.org', invite: '', code: 'x_9' });
  assert.deepEqual(link('https://cloud.example.org/join#abc'), { host: 'cloud.example.org', invite: 'abc', code: '' });
  assert.deepEqual(link('https://cloud.example.org/signin#abc'), { host: 'cloud.example.org', invite: '', code: 'abc' });
  for (const no of [
    '', 'abc', null, 'https://cloud.example.org/join', 'https://cloud.example.org/other#abc', 'http://cloud.example.org/join#abc', 'https://a.org@evil.org/join#abc',
    'dictate-delegate-beta://cloud?host=a.org', 'dictate-delegate-beta://a.org/x#key', 'dictate-delegate-beta://cloud?host=a.org&code=x&invite=y',
  ]) assert.equal(parseLink(no), null, String(no));
  // A cloud's link with something else than a host is said, not taken for another kind of link.
  for (const no of ['a.org@evil.org', 'a.org/x']) assert.throws(() => parseLink('dictate-delegate-beta://cloud?host=' + no + '&code=x'), /isn't an address/, no);
});

test('onlyHttpsExceptToThisComputer', () => {
  const c = new Cloud({ prefs: new MemoryPrefs(), vault: new MemoryVault() });
  assert.equal(c.url('/v1/x', 'http', 'a.org'), 'https://a.org/v1/x');
  assert.equal(c.url('/v1/x', 'ws', 'a.org'), 'wss://a.org/v1/x');
  assert.equal(c.url('/v1/x', 'ws', '127.0.0.1:8801'), 'ws://127.0.0.1:8801/v1/x');
  assert.equal(c.url('/', 'http', '127.0.0.1.evil.org'), 'https://127.0.0.1.evil.org/');
});

test('codes', () => {
  assert.equal(codeOf('{"error":{"code":"no_credit","message":"x"}}'), 'no_credit');
  assert.equal(codeOf('{"error":{"code":402,"message":"x"}}'), '', "a service's own code is a number");
  assert.equal(codeOf('<html>'), '');
  for (const c of ['no_credit', 'cloud_limit', 'signed_out', 'blocked', 'not_allowed', 'too_large']) assert.ok(fatal(c), c);
  for (const c of ['', 'busy', 'provider_down', 'provider_refused']) assert.ok(!fatal(c), c);
  for (const c of ['no_credit', 'cloud_limit', 'signed_out', 'too_many_live', 'provider_down']) assert.ok(!words(c).includes(c), 'said in words, not as a code: ' + c);
});
