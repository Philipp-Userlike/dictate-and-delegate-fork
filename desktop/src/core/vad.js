'use strict';
// Port of Vad.java: whether someone is speaking, from the sound itself: 20 ms frames clearly louder
// than the background, which adapts. The transcript says it too, but half a second to a second late.

const FRAME = 320;

class Vad {
  constructor() {
    this.square = 0;
    this.filled = 0;
    this.noise = 0.003;
    /** How loud it was last, 0 to 1, for the level on screen. */
    this.level = 0;
  }

  /** 16-bit little-endian mono sound (a Buffer), any length; heard(voice) is told of each full 20 ms. */
  add(pcm, length, heard) {
    for (let i = 0; i + 1 < length; i += 2) {
      const v = pcm.readInt16LE(i) / 32768;
      this.square += v * v;
      if (++this.filled < FRAME) continue;
      const rms = Math.sqrt(this.square / FRAME);
      this.square = 0;
      this.filled = 0;
      heard(this.voice(rms));
    }
  }

  voice(rms) {
    this.level = Math.min(1, rms * 8);
    if (rms < 1e-4) return false; // Digital silence (muted) says nothing about the room.
    if (rms < this.noise) this.noise = Math.max(0.0005, 0.9 * this.noise + 0.1 * rms);
    else this.noise = Math.min(this.noise * 1.01, 0.05);
    return rms > Math.max(2.5 * this.noise, 0.006);
  }
}

module.exports = { Vad, FRAME };
