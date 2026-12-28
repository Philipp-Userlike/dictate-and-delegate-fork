'use strict';
// The sound of a recording: what the worklet makes of its microphones (src/renderer/listen-worklet.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const code = fs.readFileSync(path.join(__dirname, '../src/renderer/listen-worklet.js'), 'utf8');
const RATE = 16000, BLOCK = 128;
const HEADSET = 0.5, OWN = 0.25;

/** Runs it for so many seconds; headset(t) and own(t) give the sample at second t, or null while not connected. */
function run(seconds, { headset, own = () => null, standIn = false }) {
  let Frames;
  const heard = [], said = [];
  class AudioWorkletProcessor {
    constructor() {
      this.port = { postMessage: (m) => (m.pcm ? heard.push(...new Int16Array(m.pcm)) : said.push([heard.length / RATE, m])) };
    }
  }
  vm.runInNewContext(code, { AudioWorkletProcessor, Int16Array, Math, registerProcessor: (_n, c) => (Frames = c) });
  const node = new Frames();
  if (standIn) node.port.onmessage({ data: { standIn: true } });
  const input = (of, t) => (of(t) === null ? [] : [new Float32Array(BLOCK).fill(of(t))]);
  for (let i = 0; i < seconds * RATE; i += BLOCK) node.process([input(headset, i / RATE), [], input(own, i / RATE)]);
  return { at: (t) => heard[Math.round(t * RATE)] / 32768, said };
}

test('theComputersMicrophoneRecordsUntilTheHeadsetIsAwake', () => {
  // Open after 1 s, silent for another, then there.
  const r = run(4, { headset: (t) => (t < 1 ? null : t < 2 ? 0 : HEADSET), own: () => OWN, standIn: true });
  for (const t of [0.01, 0.9, 1.5, 2.3]) assert.equal(r.at(t), OWN, `at ${t} s`);
  assert.equal(r.at(2.7), HEADSET);
  assert.equal(r.said.length, 1);
  assert.equal(r.said[0][1].awake, true);
});

test('aHeadsetThatStaysSilentIsMutedAndThatShows', () => {
  const r = run(7, { headset: () => 0, own: () => OWN, standIn: true });
  assert.equal(r.at(4.8), OWN);
  assert.equal(r.at(5.2), 0);
});

test('withoutAStandInTheMicrophoneIsHeardFromTheStart', () => {
  const r = run(1, { headset: () => HEADSET });
  assert.equal(r.at(0), HEADSET);
  assert.deepEqual(r.said, []);
});
