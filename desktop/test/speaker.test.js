'use strict';
// Speaker over a voice service that a test scripts, and a player that plays nothing.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Speaker, choice } = require('../src/core/speaker');
const { MemoryPrefs, MemoryVault } = require('../src/core/store');
const { waitFor } = require('../src/core/util');

/** Answers each text with so much PCM; hang: these get no answer until aborted. */
function service({ hang = new Set(), refuse = false } = {}) {
  const asked = [];
  let n = 0;
  const fetch = async (url, o = {}) => {
    if (!String(url).endsWith('/audio/speech')) return new Response('{}');
    const text = JSON.parse(o.body).input;
    asked.push(text);
    if (refuse) return new Response('{"error":{"message":"busy"}}', { status: 429 });
    if (hang.has(text)) return new Promise((_, no) => o.signal.addEventListener('abort', () => no(new Error('aborted'))));
    return new Response(Buffer.alloc(48_000, 7), { headers: { 'Content-Type': 'audio/pcm;rate=24000;channels=1', 'X-Generation-Id': 'gen-' + ++n } });
  };
  return { fetch, asked };
}

function player() {
  const p = {
    played: [], spoken: [], open: () => (p.opened = true), close: () => (p.opened = false), ms: 0, now: null,
    stream: (s, on) => ((p.now = on), p.played.push(s), on.onStarted(), { stop() {}, playedMs: () => p.ms, playing: () => true }),
    speak: (text, on) => ((p.now = on), p.spoken.push(text), on.onStarted(), { stop() {}, playing: () => true }),
  };
  return p;
}

function make(s, p = player(), prefs = {}) {
  const paid = [], trouble = [];
  const sp = new Speaker({
    ctx: { vault: new MemoryVault({ openrouterKey: 'k' }), prefs: new MemoryPrefs({ hfVoiceWaitMs: 1500, ...prefs }), fetch: s.fetch },
    player: p,
    trouble: (t) => trouble.push(t),
    paid: { read: (by, chars, gen) => paid.push(['read', by.id, chars, gen]), givenUp: (by, gen) => paid.push(['givenUp', by.id, gen]) },
  });
  return { sp, p, paid, trouble };
}

test('readsWithoutTheSignsAndSaysWhatItCost', async () => {
  const s = service(), { sp, p, paid, trouble } = make(s);
  let heard = null;
  sp.read('**Two** eggs.', (n) => (heard = n));
  await waitFor(() => p.played.length === 1);
  assert.deepEqual(s.asked, ['Two eggs.']);
  assert.deepEqual(paid, [['read', 'kokoro', 9, 'gen-1']]);
  p.now.onEnded(true);
  await waitFor(() => heard !== null);
  assert.equal(heard, -1);
  assert.deepEqual(trouble, ['']);
  assert.equal(p.opened, true);
  sp.close();
  assert.equal(p.opened, false);
});

test('theNextOneIsThereAlready', async () => {
  const s = service(), { sp, p } = make(s);
  sp.read('One.', () => {});
  sp.soon(['Two.', 'Three.', 'Four.']);
  await waitFor(() => s.asked.length === 4 && p.played.length === 1);
  p.now.onEnded(true);
  sp.read('Two.', () => {});
  await waitFor(() => p.played.length === 2);
  assert.equal(s.asked.filter((t) => t === 'Two.').length, 1, 'fetched once');
  sp.close();
});

test('stopSaysHowFarYouHeardAndEndsOnce', async () => {
  const s = service(), { sp, p } = make(s);
  const heard = [];
  sp.read('**Hello there**, this is a somewhat longer answer.', (n) => heard.push(n));
  await waitFor(() => p.played.length === 1);
  p.ms = 800;
  sp.stop();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(heard.length, 1);
  assert.ok(heard[0] > 5 && heard[0] < 50, String(heard[0]));
  sp.stop();
  assert.equal(heard.length, 1);
  sp.close();
});

test('whatYouWentOnFromIsGivenUpAndCounted', async () => {
  const s = service({ hang: new Set(['Slow.']) }), { sp, p, paid } = make(s);
  const heard = [];
  sp.read('Slow.', (n) => heard.push(n));
  await waitFor(() => s.asked.length === 1);
  sp.stop();
  assert.deepEqual(heard, [0]);
  await waitFor(() => paid.length > 0);
  assert.deepEqual(paid, [['givenUp', 'kokoro', '']]);
  assert.equal(p.played.length, 0);
  sp.close();
});

test('withoutAnAnswerTheComputersOwnVoiceReads', async () => {
  const s = service({ refuse: true }), { sp, p, trouble } = make(s);
  let heard = null;
  sp.read('Hello.', (n) => (heard = n));
  await waitFor(() => p.spoken.length === 1);
  await waitFor(() => trouble.length === 1);
  assert.deepEqual(trouble, ['device']);
  p.now.onError('no voice');
  await waitFor(() => heard !== null);
  assert.deepEqual(trouble, ['device', 'none']);
  assert.equal(heard, 0);
  sp.close();
});

test('theVoiceUntilOneIsChosenSpeaksYourLanguage', () => {
  assert.equal(choice(new MemoryPrefs(), 'en').id, 'kokoro');
  assert.equal(choice(new MemoryPrefs(), 'de').id, 'fish-drama');
  assert.equal(choice(new MemoryPrefs({ hfVoice: 'mai-iris' }), 'de').id, 'mai-iris');
});
