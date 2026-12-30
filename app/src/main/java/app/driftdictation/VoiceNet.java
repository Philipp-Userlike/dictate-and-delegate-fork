package app.driftdictation;

import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;

/**
 * Whether somebody speaks, from the sound itself: Silero VAD v5 (github.com/snakers4/silero-vad, MIT),
 * calculated here, so the app needs no library for it. It tells a voice from a noise as loud as one,
 * which loudness (Vad) can't. The weights are in assets/voice-net.bin, made by scripts/voice-net.py:
 * 32-bit floats, one layer after the other, in the order of Weights.
 */
final class VoiceNet {
  /** Samples of 16 kHz for one answer (32 ms), and those from before it that the model sees too. */
  static final int STEP = 512, STEP_MS = STEP / 16;
  private static final int CONTEXT = 64;
  private static final int BANDS = 129, WIDTH = 256, HOP = 128, SLICES = 4;
  /** How likely a voice must be for one to begin, and, lower, for it to go on, so that its soft ends still belong to it. */
  private static final float BEGINS = 0.5f, GOES_ON = 0.35f;
  /** From here on somebody may speak, softly or far away: enough to write it down. */
  private static final float PERHAPS = 0.2f;

  interface Heard {
    /** How likely a voice is in this step, 0 to 1. */
    void step(float p);
  }

  /** The same for every recording. */
  static final class Weights {
    final float[] stft, w1, b1, w2, b2, w3, b3, w4, b4, input, state, bias, out, outBias;

    Weights(InputStream file) throws IOException {
      FloatBuffer all = ByteBuffer.wrap(file.readAllBytes()).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer();
      stft = next(all, 2 * BANDS * WIDTH);
      w1 = next(all, 128 * BANDS * 3);
      b1 = next(all, 128);
      w2 = next(all, 64 * 128 * 3);
      b2 = next(all, 64);
      w3 = next(all, 64 * 64 * 3);
      b3 = next(all, 64);
      w4 = next(all, 128 * 64 * 3);
      b4 = next(all, 128);
      input = next(all, 512 * 128);
      state = next(all, 512 * 128);
      bias = next(all, 512);
      out = next(all, 128);
      outBias = next(all, 1);
      if (all.hasRemaining()) throw new IOException("voice-net.bin has another size");
    }

    private static float[] next(FloatBuffer all, int size) {
      float[] f = new float[size];
      all.get(f);
      return f;
    }
  }

  private final Weights w;
  /** The sound as the model sees it: what came before, the step, and its end mirrored. */
  private final float[] x = new float[CONTEXT + STEP + CONTEXT];
  private int filled;
  /** Somebody speaks, as far as it knows by now. */
  private boolean voice, perhaps;
  private final float[] bands = new float[BANDS * SLICES], l1 = new float[128 * 4], l2 = new float[64 * 2], l3 = new float[64], l4 = new float[128];
  /** What it remembers from step to step. */
  private final float[] h = new float[128], c = new float[128], gates = new float[512];

  VoiceNet(Weights w) {
    this.w = w;
  }

  /** 16-bit little-endian mono sound of 16 kHz, any length. True: somebody speaks. */
  boolean add(byte[] pcm, int length) {
    return add(pcm, length, p -> {});
  }

  boolean add(byte[] pcm, int length, Heard heard) {
    for (int i = 0; i + 1 < length; i += 2) {
      x[CONTEXT + filled] = (short) ((pcm[i] & 0xff) | pcm[i + 1] << 8) / 32768f;
      if (++filled < STEP) continue;
      filled = 0;
      float p = step();
      voice = p >= (voice ? GOES_ON : BEGINS);
      perhaps = p >= PERHAPS;
      heard.step(p);
      System.arraycopy(x, STEP, x, 0, CONTEXT);
    }
    return voice;
  }

  /** Somebody may speak: what is written down goes by this, so that no soft voice is left out. */
  boolean perhaps() {
    return perhaps;
  }

  private float step() {
    for (int i = 0, end = CONTEXT + STEP; i < CONTEXT; i++) x[end + i] = x[end - 2 - i];
    for (int b = 0; b < BANDS; b++)
      for (int t = 0; t < SLICES; t++) {
        float re = 0, im = 0;
        for (int i = 0, r = b * WIDTH, j = (b + BANDS) * WIDTH, at = t * HOP; i < WIDTH; i++) {
          re += w.stft[r + i] * x[at + i];
          im += w.stft[j + i] * x[at + i];
        }
        bands[b * SLICES + t] = (float) Math.sqrt(re * re + im * im);
      }
    convolve(bands, BANDS, 4, w.w1, w.b1, 1, l1);
    convolve(l1, 128, 4, w.w2, w.b2, 2, l2);
    convolve(l2, 64, 2, w.w3, w.b3, 2, l3);
    convolve(l3, 64, 1, w.w4, w.b4, 1, l4);
    // A step of an LSTM: the gates in, forget, cell, out.
    for (int g = 0; g < 512; g++) {
      float s = w.bias[g];
      for (int i = 0, at = g * 128; i < 128; i++) s += w.input[at + i] * l4[i] + w.state[at + i] * h[i];
      gates[g] = s;
    }
    float p = w.outBias[0];
    for (int i = 0; i < 128; i++) {
      c[i] = sigmoid(gates[128 + i]) * c[i] + sigmoid(gates[i]) * (float) Math.tanh(gates[256 + i]);
      h[i] = sigmoid(gates[384 + i]) * (float) Math.tanh(c[i]);
      if (h[i] > 0) p += w.out[i] * h[i];
    }
    return sigmoid(p);
  }

  /** A convolution over time, three slices wide, with a rectifier behind it. x: channels × slices, one channel after the other. */
  private static void convolve(float[] x, int channels, int slices, float[] weight, float[] bias, int step, float[] out) {
    int to = (slices + step - 1) / step;
    for (int o = 0; o < bias.length; o++)
      for (int t = 0; t < to; t++) {
        float s = bias[o];
        for (int k = 0; k < 3; k++) {
          int at = t * step + k - 1;
          if (at < 0 || at >= slices) continue;
          for (int c = 0, w = o * channels * 3 + k, i = at; c < channels; c++, w += 3, i += slices) s += weight[w] * x[i];
        }
        out[o * to + t] = Math.max(0, s);
      }
  }

  private static float sigmoid(float x) {
    return (float) (1 / (1 + Math.exp(-x)));
  }
}
