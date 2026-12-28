'use strict';
// Port of SentSound.java. Two short rising notes, made here: a message sent with the send word has reached the assistant's side.

const RATE = 22_050;

/** How loud, of full scale: well below the voice that reads answers. */
const VOLUME = 0.12;

/** [frequency Hz, length ms], one after the other. */
const NOTES = [
  [660, 70],
  [990, 90],
];

/** 16-bit little-endian samples: sine notes, each faded in and out so nothing clicks. */
function pcm() {
  const samples = [];
  for (const [hz, ms] of NOTES) {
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
