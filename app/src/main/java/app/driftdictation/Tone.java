package app.driftdictation;

import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;

/** Short notes, made on the phone, for what you should know while you aren't looking. */
enum Tone {
  /** A message sent with the send word has reached the assistant's side. */
  SENT(new int[][] {{660, 70}, {990, 90}}),
  /** What you say in a call isn't being written down for now: three falling notes. */
  LOST(new int[][] {{784, 50}, {659, 50}, {523, 80}}),
  /** It is again: three rising ones. */
  BACK(new int[][] {{523, 50}, {659, 50}, {784, 80}});

  static final int RATE = 22_050;

  /** How loud, of full scale: well below the voice that reads answers. */
  private static final double VOLUME = 0.12;

  /** {frequency Hz, length ms}, one after the other. */
  private final int[][] notes;

  Tone(int[][] notes) {
    this.notes = notes;
  }

  /** To be released when it has played. callMode: the phone is in communication mode, as while answers are read aloud (CallAudio); this then plays where they do. */
  AudioTrack play(boolean callMode) {
    short[] pcm = pcm();
    AudioTrack track =
        new AudioTrack.Builder()
            .setAudioAttributes(
                new AudioAttributes.Builder()
                    // Outside call mode call audio would come from the earpiece. As ASSISTANT it isn't recorded as the phone's sound either.
                    .setUsage(callMode ? AudioAttributes.USAGE_VOICE_COMMUNICATION : AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build())
            .setAudioFormat(
                new AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(RATE)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                    .build())
            .setTransferMode(AudioTrack.MODE_STATIC)
            .setBufferSizeInBytes(pcm.length * 2)
            .build();
    track.write(pcm, 0, pcm.length);
    track.play();
    return track;
  }

  /** 16-bit samples: sine notes, each faded in and out so nothing clicks. */
  short[] pcm() {
    int total = 0;
    for (int[] n : notes) total += RATE * n[1] / 1000;
    short[] out = new short[total];
    int at = 0;
    for (int[] n : notes) {
      int length = RATE * n[1] / 1000, fade = RATE * 12 / 1000;
      for (int i = 0; i < length; i++) {
        double loud = Math.min(1, Math.min(i, length - 1 - i) / (double) fade);
        out[at + i] = (short) Math.round(Math.sin(2 * Math.PI * n[0] * i / RATE) * loud * VOLUME * Short.MAX_VALUE);
      }
      at += length;
    }
    return out;
  }
}
