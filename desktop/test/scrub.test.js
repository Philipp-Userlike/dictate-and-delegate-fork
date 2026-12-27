'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const scrub = require('../src/core/scrub');

test('whatWasSaidAndTheKeyDontComeBackWithAnError', () => {
  const sent = JSON.stringify({ model: 'a/b', messages: [{ role: 'user', content: 'Dear Anna,\nthe museum closes at "six" on Sunday evening.' }] });
  const back = JSON.stringify({ error: { code: 400, message: 'Bad input: the museum closes at "six" on Sunday evening. for key sk-or-v1-0123456789abcdef', type: 'invalid_request' } });
  const got = scrub.answer(back, sent), o = JSON.parse(got);
  assert.ok(!/museum|Sunday|0123456789/.test(got), got);
  assert.match(o.error.message, /^Bad input: /);
  assert.equal(o.error.type, 'invalid_request');
});

test('whatHelpsStays', () => {
  const m = '{"error":{"code":402,"message":"This request requires more credits, or fewer max_tokens.","metadata":{"provider_name":"Azure"}}}';
  assert.equal(scrub.answer(m, '{"model":"x","messages":[]}'), m);
  assert.equal(scrub.keys('HTTP 401 invalid_api_key Bearer abc.def req 5b0c1c8e-7f5b'), 'HTTP 401 invalid_api_key ••• req 5b0c1c8e-7f5b');
});
