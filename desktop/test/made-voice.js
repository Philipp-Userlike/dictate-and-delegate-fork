'use strict';
// What VoiceNet takes for a voice, calculated: pulses at a voice's pitch through the resonances of
// vowels, four syllables a second. And a noise about as loud.

const VOWELS = [[700, 1200, 2500], [300, 2300, 3000], [500, 900, 2400], [400, 2000, 2600]];

function madeVoice(seconds) {
  const b = Buffer.alloc(seconds * 32_000),
    y = [[0, 0], [0, 0], [0, 0]];
  let phase = 0;
  for (let i = 0; i < b.length / 2; i++) {
    const t = i / 16_000,
      syllable = t * 4,
      vowel = VOWELS[Math.floor(syllable) % 4];
    phase += (120 * (1 + 0.15 * Math.sin(t * 5))) / 16_000;
    let sum = 0;
    const pulse = phase >= 1 ? 1 : 0;
    phase -= pulse;
    for (let k = 0; k < 3; k++) {
      const now = pulse + 1.94 * Math.cos((2 * Math.PI * vowel[k]) / 16_000) * y[k][0] - 0.9409 * y[k][1];
      y[k] = [now, y[k][0]];
      sum += now / (k + 1);
    }
    b.writeInt16LE(Math.max(-32_000, Math.min(32_000, Math.round(sum * Math.sqrt(Math.sin(Math.PI * (syllable % 1))) * 3000))), i * 2);
  }
  return b;
}

function madeNoise(seconds) {
  const b = Buffer.alloc(seconds * 32_000);
  let s = 1;
  for (let i = 0; i < b.length; i += 2) {
    s = (s * 1_103_515_245 + 12_345) % 2_147_483_648;
    b.writeInt16LE(Math.round((s / 2_147_483_648 - 0.5) * 8000), i);
  }
  return b;
}

module.exports = { madeVoice, madeNoise };
