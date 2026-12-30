'use strict';
// Port of VoiceNet.java. Whether somebody speaks, from the sound itself: Silero VAD v5
// (github.com/snakers4/silero-vad, MIT), calculated here, so the app needs no library for it. It tells
// a voice from a noise as loud as one, which loudness (Vad) can't. The weights are in assets/voice-net.bin,
// made by scripts/voice-net.py: 32-bit floats, one layer after the other, in the order of LAYERS.

const assets = require('./assets');

/** Samples of 16 kHz for one answer (32 ms), and those from before it that the model sees too. */
const STEP = 512,
  CONTEXT = 64;
/** How likely a voice must be for one to begin, and, lower, for it to go on, so that its soft ends still belong to it. */
const BEGINS = 0.5,
  GOES_ON = 0.35;
/** From here on somebody may speak, softly or far away: enough to write it down. */
const PERHAPS = 0.2;
const BANDS = 129,
  WIDTH = 256,
  HOP = 128,
  SLICES = 4;
/** Name and size, in the order of the file. */
const LAYERS = { stft: 2 * BANDS * WIDTH, w1: 128 * BANDS * 3, b1: 128, w2: 64 * 128 * 3, b2: 64, w3: 64 * 64 * 3, b3: 64, w4: 128 * 64 * 3, b4: 128, input: 512 * 128, state: 512 * 128, bias: 512, out: 128, outBias: 1 };

let loaded = null;

function weights() {
  if (loaded) return loaded;
  const file = assets.read('voice-net.bin', null);
  const all = new Float32Array(file.buffer.slice(file.byteOffset, file.byteOffset + file.length));
  const w = {};
  let at = 0;
  for (const [name, size] of Object.entries(LAYERS)) w[name] = all.subarray(at, (at += size));
  if (at !== all.length) throw new Error('voice-net.bin has another size: ' + all.length);
  return (loaded = w);
}

/** A convolution over time, three slices wide, with a rectifier behind it. x: channels × slices, one channel after the other. */
function convolve(x, channels, slices, weight, bias, step, out) {
  const to = Math.ceil(slices / step);
  for (let o = 0; o < bias.length; o++)
    for (let t = 0; t < to; t++) {
      let s = bias[o];
      for (let k = 0; k < 3; k++) {
        const at = t * step + k - 1;
        if (at < 0 || at >= slices) continue;
        for (let c = 0, w = o * channels * 3 + k, i = at; c < channels; c++, w += 3, i += slices) s += weight[w] * x[i];
      }
      out[o * to + t] = s > 0 ? s : 0;
    }
  return to;
}

const sigmoid = (x) => 1 / (1 + Math.exp(-x));

class VoiceNet {
  constructor() {
    this.w = weights();
    /** The sound as the model sees it: what came before, the step, and its end mirrored. */
    this.x = new Float32Array(CONTEXT + STEP + CONTEXT);
    this.filled = 0;
    /** Somebody speaks, as far as it knows by now. */
    this.voice = false;
    /** Somebody may speak: what is written down goes by this, so that no soft voice is left out. */
    this.perhaps = false;
    this.bands = new Float32Array(BANDS * SLICES);
    this.l1 = new Float32Array(128 * 4);
    this.l2 = new Float32Array(64 * 2);
    this.l3 = new Float32Array(64);
    this.l4 = new Float32Array(128);
    /** What it remembers from step to step. */
    this.h = new Float32Array(128);
    this.c = new Float32Array(128);
    this.gates = new Float32Array(512);
  }

  /** 16-bit little-endian mono sound of 16 kHz (a Buffer), any length; heard(p) is told how likely a voice is in each full step, 0 to 1. True: somebody speaks. */
  add(pcm, length, heard = () => {}) {
    for (let i = 0; i + 1 < length; i += 2) {
      this.x[CONTEXT + this.filled] = pcm.readInt16LE(i) / 32768;
      if (++this.filled < STEP) continue;
      this.filled = 0;
      const p = this.step();
      this.voice = p >= (this.voice ? GOES_ON : BEGINS);
      this.perhaps = p >= PERHAPS;
      heard(p);
      this.x.copyWithin(0, STEP, STEP + CONTEXT);
    }
    return this.voice;
  }

  step() {
    const { x, w, bands, h, c, gates } = this;
    for (let i = 0, end = CONTEXT + STEP; i < CONTEXT; i++) x[end + i] = x[end - 2 - i];
    for (let b = 0; b < BANDS; b++)
      for (let t = 0; t < SLICES; t++) {
        let re = 0,
          im = 0;
        for (let i = 0, r = b * WIDTH, j = (b + BANDS) * WIDTH, at = t * HOP; i < WIDTH; i++) {
          re += w.stft[r + i] * x[at + i];
          im += w.stft[j + i] * x[at + i];
        }
        bands[b * SLICES + t] = Math.sqrt(re * re + im * im);
      }
    convolve(bands, BANDS, 4, w.w1, w.b1, 1, this.l1);
    convolve(this.l1, 128, 4, w.w2, w.b2, 2, this.l2);
    convolve(this.l2, 64, 2, w.w3, w.b3, 2, this.l3);
    convolve(this.l3, 64, 1, w.w4, w.b4, 1, this.l4);
    // A step of an LSTM: the gates in, forget, cell, out.
    for (let g = 0; g < 512; g++) {
      let s = w.bias[g];
      for (let i = 0, at = g * 128; i < 128; i++) s += w.input[at + i] * this.l4[i] + w.state[at + i] * h[i];
      gates[g] = s;
    }
    let p = w.outBias[0];
    for (let i = 0; i < 128; i++) {
      c[i] = sigmoid(gates[128 + i]) * c[i] + sigmoid(gates[i]) * Math.tanh(gates[256 + i]);
      h[i] = sigmoid(gates[384 + i]) * Math.tanh(c[i]);
      if (h[i] > 0) p += w.out[i] * h[i];
    }
    return sigmoid(p);
  }
}

module.exports = { VoiceNet, STEP, STEP_MS: STEP / 16 };
