package app.driftdictation;

/**
 * Shortens the silence in a voice's sound (16-bit PCM). An answer is read sentence by sentence, and the
 * voices put up to a second of silence around each one, and also between sentences of one text.
 * The words themselves are never touched, and a pause stays a pause.
 */
final class Pauses {
  interface Out {
    void add(byte[] pcm, int off, int n);
  }

  /** Of a silence, the longest that stays: between words, at the end, and before the first word. */
  static final int LONGEST_MS = 350, END_MS = 200, START_MS = 60;
  /** Quieter than this (of 1) is silence. The voices' own pauses are far below, their softest sounds above. */
  static final double QUIET = 0.006;
  private static final int FRAME_MS = 10;

  private final Out out;
  private final byte[] frame;
  private int filled;
  /** Silence passed on since the last sound, and what of it waits for the next sound: always its last part. */
  private int passed = END_MS;
  private final byte[] held;
  private int waiting;
  private boolean begun;

  Pauses(int rate, int channels, Out out) {
    this.out = out;
    frame = new byte[Math.max(1, rate * FRAME_MS / 1000) * 2 * Math.max(1, channels)];
    held = new byte[frame.length * ((LONGEST_MS - END_MS) / FRAME_MS)];
  }

  void add(byte[] b, int off, int n) {
    while (n > 0) {
      int k = Math.min(n, frame.length - filled);
      System.arraycopy(b, off, frame, filled, k);
      filled += k;
      off += k;
      n -= k;
      if (filled == frame.length) {
        whole();
        filled = 0;
      }
    }
  }

  /**
   * No more comes: a last piece of a frame may be the end of a word. The silence that waits isn't needed,
   * unless there was nothing else: then a little of it plays, and the piece counts as read.
   */
  void end() {
    if (filled > 0 && loud(filled) || !begun) {
      release();
      out.add(frame, 0, filled / 2 * 2);
    }
    filled = 0;
  }

  private void whole() {
    if (loud(frame.length)) {
      release();
      out.add(frame, 0, frame.length);
      passed = 0;
      begun = true;
    } else if (passed < END_MS) {
      out.add(frame, 0, frame.length);
      passed += FRAME_MS;
    } else {
      if (waiting == held.length) System.arraycopy(held, frame.length, held, 0, waiting -= frame.length);
      System.arraycopy(frame, 0, held, waiting, frame.length);
      waiting += frame.length;
    }
  }

  private void release() {
    int keep = begun ? waiting : Math.min(waiting, frame.length * (START_MS / FRAME_MS));
    if (keep > 0) out.add(held, waiting - keep, keep);
    waiting = 0;
  }

  private boolean loud(int bytes) {
    double sum = 0;
    int n = bytes / 2;
    for (int i = 0; i < n; i++) {
      double v = (short) ((frame[2 * i] & 0xff) | frame[2 * i + 1] << 8) / 32768.0;
      sum += v * v;
    }
    return n > 0 && Math.sqrt(sum / n) >= QUIET;
  }
}
