'use strict';
// Port of VoiceNetTest.java: a voice is told from a noise as loud as one.
const test = require('node:test');
const assert = require('node:assert/strict');
const { VoiceNet, STEP_MS } = require('../src/core/voice-net');
const { Vad } = require('../src/core/vad');
const { madeVoice, madeNoise } = require('./made-voice');

/** ms with a voice in them, heard in pieces of 20 ms. */
function voiced(sound, net = new VoiceNet()) {
  let ms = 0;
  for (let at = 0; at < sound.length; at += 640) net.add(sound.subarray(at, at + 640), 640, () => (ms += net.voice ? STEP_MS : 0));
  return ms;
}

test('aVoiceIsToldFromANoise', () => {
  assert.ok(voiced(madeVoice(3)) > 2500);
  assert.ok(voiced(madeNoise(3)) < 100);
  let loud = 0;
  new Vad().add(madeNoise(3), 96_000, (v) => (loud += v ? 20 : 0));
  assert.ok(loud > 1500, "loudness can't tell: " + loud);
});

test('aSoftVoiceMayBeOneBeforeItIsOneForSure', () => {
  const voice = madeVoice(3), noise = madeNoise(3), net = new VoiceNet();
  for (let i = 0; i < voice.length; i += 2) voice.writeInt16LE(Math.round((voice.readInt16LE(i) + noise.readInt16LE(i)) / 20), i);
  let sure = 0, perhaps = 0;
  net.add(voice, voice.length, () => ((sure += net.voice), (perhaps += net.perhaps)));
  assert.ok(perhaps > sure + 8, `${perhaps} of 93 steps, ${sure} for sure`);
});

test('aVoiceEndsSoonAfterTheLastWord', () => {
  const net = new VoiceNet();
  voiced(madeVoice(3), net);
  assert.ok(voiced(Buffer.alloc(64_000), net) <= 300);
  assert.ok(!net.voice);
});

// What the original model says of the same sound, to the third digit.
test('itCalculatesWhatTheOriginalDoes', () => {
  const heard = [];
  new VoiceNet().add(madeVoice(1), 32_000, (p) => heard.push(p));
  assert.deepEqual(heard.slice(0, 31).filter((_, i) => i % 5 === 0).map((p) => p.toFixed(3)), ['0.956', '0.150', '0.995', '0.997', '0.688', '0.971', '0.943']);
});
