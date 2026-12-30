package app.driftdictation;

/**
 * What VoiceNet takes for a voice, calculated: pulses at a voice's pitch through the resonances of
 * vowels, four syllables a second. And a noise about as loud.
 */
final class MadeVoice {
  private static final int[][] VOWELS = {{700, 1200, 2500}, {300, 2300, 3000}, {500, 900, 2400}, {400, 2000, 2600}};

  static byte[] voice(double seconds) {
    byte[] b = new byte[(int) (seconds * 32_000)];
    double[][] y = new double[3][2];
    double phase = 0;
    for (int i = 0; i < b.length / 2; i++) {
      double t = i / 16_000.0, syllable = t * 4;
      int[] vowel = VOWELS[(int) syllable % 4];
      phase += 120 * (1 + 0.15 * Math.sin(t * 5)) / 16_000;
      int pulse = phase >= 1 ? 1 : 0;
      phase -= pulse;
      double sum = 0;
      for (int k = 0; k < 3; k++) {
        double now = pulse + 1.94 * Math.cos(2 * Math.PI * vowel[k] / 16_000) * y[k][0] - 0.9409 * y[k][1];
        y[k][1] = y[k][0];
        y[k][0] = now;
        sum += now / (k + 1);
      }
      put(b, i, Math.round(sum * Math.sqrt(Math.sin(Math.PI * (syllable % 1))) * 3000));
    }
    return b;
  }

  static byte[] noise(double seconds) {
    byte[] b = new byte[(int) (seconds * 32_000)];
    long s = 1;
    for (int i = 0; i < b.length / 2; i++) {
      s = (s * 1_103_515_245 + 12_345) % 2_147_483_648L;
      put(b, i, Math.round((s / 2_147_483_648.0 - 0.5) * 8000));
    }
    return b;
  }

  private static void put(byte[] b, int i, long v) {
    v = Math.max(-32_000, Math.min(32_000, v));
    b[2 * i] = (byte) v;
    b[2 * i + 1] = (byte) (v >> 8);
  }

  private MadeVoice() {}
}
