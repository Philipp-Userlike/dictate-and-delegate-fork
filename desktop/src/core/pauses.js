'use strict';
// Port of Pauses.java. Shortens the silence in a voice's sound (16-bit PCM). An answer is read sentence by
// sentence, and the voices put up to a second of silence around each one, and also between sentences of one
// text. The words themselves are never touched, and a pause stays a pause.

/** Of a silence, the longest that stays: between words, at the end, and before the first word. */
const LONGEST_MS = 350,
  END_MS = 200,
  START_MS = 60;
/** Quieter than this (of 1) is silence. The voices' own pauses are far below, their softest sounds above. */
const QUIET = 0.006;
const FRAME_MS = 10;

class Pauses {
  /** out(buffer): what stays of it. */
  constructor(rate, channels, out) {
    this.out = out;
    this.size = Math.max(1, Math.floor((rate * FRAME_MS) / 1000)) * 2 * Math.max(1, channels);
    this.rest = Buffer.alloc(0);
    /** Silence passed on since the last sound, and what of it waits for the next sound: always its last part. */
    this.passed = END_MS;
    this.held = [];
    this.begun = false;
  }

  add(b) {
    const all = this.rest.length ? Buffer.concat([this.rest, b]) : b,
      stays = [];
    let at = 0;
    for (; at + this.size <= all.length; at += this.size) this.frame(all.subarray(at, at + this.size), stays);
    this.rest = Buffer.from(all.subarray(at));
    if (stays.length) this.out(Buffer.concat(stays));
  }

  /**
   * No more comes: a last piece of a frame may be the end of a word. The silence that waits isn't needed,
   * unless there was nothing else: then a little of it plays, and the piece counts as read.
   */
  end() {
    const last = this.rest.subarray(0, Math.floor(this.rest.length / 2) * 2);
    this.rest = Buffer.alloc(0);
    if (!loud(last) && this.begun) return;
    const b = Buffer.concat([...this.release(), last]);
    if (b.length) this.out(b);
  }

  frame(f, stays) {
    if (loud(f)) {
      stays.push(...this.release(), f);
      this.passed = 0;
      this.begun = true;
    } else if (this.passed < END_MS) {
      stays.push(f);
      this.passed += FRAME_MS;
    } else {
      this.held.push(Buffer.from(f));
      if (this.held.length > (LONGEST_MS - END_MS) / FRAME_MS) this.held.shift();
    }
  }

  release() {
    const h = this.begun ? this.held : this.held.slice(-START_MS / FRAME_MS);
    this.held = [];
    return h;
  }
}

function loud(b) {
  const n = b.length / 2;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const v = b.readInt16LE(2 * i) / 32768;
    sum += v * v;
  }
  return n > 0 && Math.sqrt(sum / n) >= QUIET;
}

module.exports = { Pauses, LONGEST_MS, END_MS, START_MS };
