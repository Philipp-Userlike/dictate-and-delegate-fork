package app.driftdictation;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import org.junit.Test;

/** A voice is told from a noise as loud as one. */
public class VoiceNetTest {
  private static VoiceNet net() throws IOException {
    try (InputStream in = Files.newInputStream(Path.of("src/main/assets/voice-net.bin"))) {
      return new VoiceNet(new VoiceNet.Weights(in));
    }
  }

  /** ms with a voice in them, heard in pieces of 20 ms. */
  private static int voiced(byte[] sound, VoiceNet net) {
    int ms = 0;
    byte[] piece = new byte[640];
    for (int at = 0; at < sound.length; at += 640) {
      System.arraycopy(sound, at, piece, 0, 640);
      if (net.add(piece, 640)) ms += 20;
    }
    return ms;
  }

  @Test
  public void aVoiceIsToldFromANoise() throws Exception {
    assertTrue(voiced(MadeVoice.voice(3), net()) > 2500);
    assertTrue(voiced(MadeVoice.noise(3), net()) < 100);
    int[] loud = {0};
    new Vad().add(MadeVoice.noise(3), 96_000, v -> loud[0] += v ? 20 : 0);
    assertTrue("loudness can't tell: " + loud[0], loud[0] > 1500);
  }

  @Test
  public void aSoftVoiceMayBeOneBeforeItIsOneForSure() throws Exception {
    byte[] voice = MadeVoice.voice(3), noise = MadeVoice.noise(3), step = new byte[2 * VoiceNet.STEP];
    for (int i = 0; i < voice.length; i += 2) {
      long v = Math.round((((short) (voice[i] & 0xff | voice[i + 1] << 8)) + ((short) (noise[i] & 0xff | noise[i + 1] << 8))) / 20.0);
      voice[i] = (byte) v;
      voice[i + 1] = (byte) (v >> 8);
    }
    VoiceNet net = net();
    int sure = 0, perhaps = 0;
    for (int at = 0; at + step.length <= voice.length; at += step.length) {
      System.arraycopy(voice, at, step, 0, step.length);
      if (net.add(step, step.length)) sure++;
      if (net.perhaps()) perhaps++;
    }
    assertTrue(perhaps + " of 93 steps, " + sure + " for sure", perhaps > sure + 8);
  }

  @Test
  public void aVoiceEndsSoonAfterTheLastWord() throws Exception {
    VoiceNet net = net();
    voiced(MadeVoice.voice(3), net);
    assertTrue(voiced(new byte[64_000], net) <= 300);
    assertFalse(net.add(new byte[640], 640));
  }

  /** What the original model says of the same sound, to the third digit. */
  @Test
  public void itCalculatesWhatTheOriginalDoes() throws Exception {
    List<String> heard = new ArrayList<>();
    int[] i = {0};
    net().add(MadeVoice.voice(1), 32_000, p -> {
      if (i[0]++ % 5 == 0) heard.add(String.format(Locale.ROOT, "%.3f", p));
    });
    assertEquals(List.of("0.956", "0.150", "0.995", "0.997", "0.688", "0.971", "0.943"), heard);
  }
}
