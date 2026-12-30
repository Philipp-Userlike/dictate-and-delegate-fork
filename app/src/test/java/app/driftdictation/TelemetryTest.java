package app.driftdictation;

import static org.junit.Assert.*;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.util.*;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

/** What goes to the assistant's side by itself: numbers and codes, bounded, never text. */
public class TelemetryTest {
  @Test
  public void textNeverPassesAsACode() {
    assertEquals("connect timeout", Telemetry.code("connect timeout"));
    assertEquals("microsoft/mai-transcribe-2.5", Telemetry.code("microsoft/mai-transcribe-2.5"));
    for (String s : List.of("Hi Anna, can you ship it?", "anna@example.org", "Grüße", "a\nb", "x".repeat(81), "\"quoted\"")) assertEquals("other", Telemetry.code(s).equals("Hi Anna can you ship it?") ? "leak" : Telemetry.code(s));
  }

  /** The delivery's own connection leaves nothing to deliver, under the name it's logged with; others do. */
  @Test
  public void aDeliverysConnectionIsNoEvent() {
    assertTrue(Telemetry.noise(Telemetry.what("link connect")));
    assertTrue(Telemetry.noise(Telemetry.what("update")));
    assertEquals(false, Telemetry.noise(Telemetry.what("OpenRouter transcribe a/b")));
  }

  @Test
  public void anExceptionsMessageStaysHere() {
    String e = Telemetry.error(new IOException("The note 'call the doctor' was deleted"));
    assertFalse(e, e.contains("doctor"));
    assertFalse(e, e.contains("note"));
    assertEquals("HTTP 429", Telemetry.error(new OpenRouter.Busy(429, "secret words", 0)));
    assertEquals("HTTP 400", Telemetry.error(new IOException("x", new OpenRouter.Refused(400, "secret words"))));
    assertEquals("", Telemetry.error(null));
  }

  @Test
  public void theCarrierStaysOut() {
    assertEquals("mobile", Telemetry.net("mobile Carrier (data SIM 1)"));
    assertEquals("wifi", Telemetry.net("mobile X → wifi"));
    assertEquals("none", Telemetry.net("offline"));
    assertEquals("other", Telemetry.net(null));
    assertEquals("link connect", Telemetry.what("link"));
    assertEquals("file", Telemetry.what("link file"));
    assertEquals("transcribe", Telemetry.what("OpenRouter transcribe a/b"));
    assertEquals("a/b", Telemetry.model("OpenRouter transcribe a/b"));
  }

  private static String event(long at) throws Exception {
    return new JSONObject().put("id", UUID.randomUUID().toString()).put("at", at).put("kind", "alive").toString();
  }

  @Test
  public void theFileIsBoundedAndSurvivesACutLine() throws Exception {
    long now = 1_800_000_000_000L;
    List<String> lines = new ArrayList<>();
    lines.add(event(now - Telemetry.KEEP_MS - 1));
    for (int i = 0; i < Telemetry.KEEP + 20; i++) lines.add(event(now - i));
    lines.add("{\"id\":\"cut o");
    assertEquals(Telemetry.KEEP, Telemetry.bounded(lines, now).size());
    assertEquals(2, Telemetry.bounded(List.of(event(now + 60_000), event(now), "{\"cut"), now).size());
  }

  @Test
  public void aBatchFitsBbAndIsValidJson() throws Exception {
    List<String> lines = new ArrayList<>();
    for (int i = 0; i < 1000; i++) lines.add(new Telemetry.Event("problem").put("error", "x".repeat(80)).put("what", "y".repeat(80)).put("a", "z".repeat(80)).put("b", "w".repeat(80)).json.toString());
    List<String> batch = Telemetry.batch(lines);
    assertTrue(batch.size() > 0 && batch.size() <= Telemetry.BATCH);
    String envelope = Telemetry.envelope(new JSONObject().put("v", 1).put("device", "d"), batch);
    assertEquals(batch.size(), new JSONObject(envelope).getJSONArray("events").length());
    // One too long alone still goes: it must not hold up the rest for ever.
    assertEquals(1, Telemetry.batch(List.of("x".repeat(Telemetry.BATCH_CHARS + 1), "y")).size());
    assertEquals(0, new JSONObject(Telemetry.envelope(new JSONObject().put("v", 1), List.of())).getJSONArray("events").length());
  }

  @Test
  public void sendEverythingsTechnicalPartHasNoText() throws Exception {
    JSONObject note = new JSONObject().put("id", "n1").put("status", "failed").put("text", "call the doctor").put("title", "doctor").put("said", "doctor").put("log", new JSONArray().put("speech 900 ms"));
    String s = Everything.steps(note);
    assertFalse(s, s.contains("doctor"));
    assertTrue(s, s.contains("speech 900 ms"));
    try (var in = new java.util.zip.GZIPInputStream(new java.io.ByteArrayInputStream(Everything.gzip("Grüße")))) {
      assertEquals("Grüße", new String(in.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8));
    }
  }

  @Test
  public void aReportHasNoNoteOfAnotherAssistant() throws Exception {
    JSONObject dictated = new JSONObject().put("id", "n1").put("status", "failed");
    JSONObject second = new JSONObject().put("id", "n2");
    NoteFlow.wantSent(second, 1, 1_000);
    JSONObject old = new JSONObject().put("id", "n3").put("chiefThread", "t"); // From before there were two.
    assertTrue(Everything.concerns(dictated, 0) && Everything.concerns(dictated, 1));
    assertTrue(!Everything.concerns(second, 0) && Everything.concerns(second, 1));
    assertTrue(Everything.concerns(old, 0) && !Everything.concerns(old, 1));
  }

  /** A recording is a chat: whom it is for stands with its parts, also when nothing of it could be written down yet. */
  @Test
  public void aReportHasNoChatWithAnotherAssistant() throws Exception {
    assertTrue(!Everything.concerns(chat(1), 0) && Everything.concerns(chat(1), 1));
    assertTrue(Everything.concerns(chat(0), 0) && !Everything.concerns(chat(0), 1));
    assertTrue(!Everything.concerns(chat(0, 1), 0) && !Everything.concerns(chat(0, 1), 1));
    for (int nobody : new int[] {Chat.NOBODY, Chat.BUILT_IN}) assertTrue(Everything.concerns(chat(nobody), 0) && Everything.concerns(chat(nobody), 1));
    JSONObject asked = chat(Chat.NOBODY).put("chatAsk", new JSONObject().put("to", 1));
    assertTrue(!Everything.concerns(asked, 0) && Everything.concerns(asked, 1));
  }

  private static JSONObject chat(int... to) throws Exception {
    Chat c = new Chat();
    for (int a : to) {
      Chat.Item i = new Chat.Item();
      i.handedTo = a;
      c.add(i);
    }
    return new JSONObject().put("id", "c").put("chat", new JSONObject(c.json().toString()));
  }

  private static File pcm(int bytes, int value) throws IOException {
    File f = File.createTempFile("pcm", ".pcm");
    f.deleteOnExit();
    byte[] b = new byte[bytes];
    for (int i = 1; i < bytes; i += 2) b[i] = (byte) value;
    Files.write(f.toPath(), b);
    return f;
  }

  @Test
  public void aRecordingWithNothingInIt() throws Exception {
    int second = AudioFiles.BYTES_PER_SECOND;
    assertTrue(DictationService.nothingRecorded(pcm(0, 0)));
    assertTrue(DictationService.nothingRecorded(pcm(second / 20, 20)));
    assertFalse("a clipped Ja", DictationService.nothingRecorded(pcm(second / 5, 20)));
    assertTrue(DictationService.nothingRecorded(pcm(second * 9 / 10, 0)));
    // A short word, and a longer silence (said as such, with the microphone's name): not this.
    assertFalse(DictationService.nothingRecorded(pcm(second / 2, 20)));
    assertFalse(DictationService.nothingRecorded(pcm(second * 2, 0)));
    // Gone is not empty.
    assertFalse(DictationService.nothingRecorded(new File("/nonexistent/x.pcm")));
  }
}
