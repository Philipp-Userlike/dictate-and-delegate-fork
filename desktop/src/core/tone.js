'use strict';
// Port of Tone.java. Short notes, made here, for what you should know while you aren't looking.

const RATE = 22_050;

/** How loud, of full scale: well below the voice that reads answers. */
const VOLUME = 0.12;

/** [frequency Hz, length ms], one after the other. */
const TONES = {
  // A message sent with the send word has reached the assistant's side.
  SENT: [
    [660, 70],
    [990, 90],
  ],
  // What you say in a call isn't being written down for now: three falling notes.
  LOST: [
    [784, 50],
    [659, 50],
    [523, 80],
  ],
  // It is again: three rising ones.
  BACK: [
    [523, 50],
    [659, 50],
    [784, 80],
  ],
};

/** 16-bit little-endian samples: sine notes, each faded in and out so nothing clicks. */
function pcm(tone) {
  const samples = [];
  for (const [hz, ms] of TONES[tone]) {
    const length = Math.trunc((RATE * ms) / 1000),
      fade = Math.trunc((RATE * 12) / 1000);
    for (let i = 0; i < length; i++) {
      const loud = Math.min(1, Math.min(i, length - 1 - i) / fade);
      samples.push(Math.round(Math.sin((2 * Math.PI * hz * i) / RATE) * loud * VOLUME * 32767));
    }
  }
  const b = Buffer.alloc(samples.length * 2);
  samples.forEach((s, i) => b.writeInt16LE(s, i * 2));
  return b;
}

module.exports = { RATE, pcm };
