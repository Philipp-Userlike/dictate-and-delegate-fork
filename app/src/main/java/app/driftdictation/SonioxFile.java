package app.driftdictation;

import static app.driftdictation.I18n.tr;

import android.content.Context;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Writing a recording down with the user's own Soniox key, when OpenRouter can't do it at all: no
 * credit, a refused key, not reachable, every model busy. Soniox takes a file, writes it down in the
 * background and is asked until it's done. The file and the text are deleted there afterwards (what
 * can't be deleted goes there by itself after 30 days).
 */
final class SonioxFile {
  private SonioxFile() {}

  static final String MODEL = "soniox/stt-async-v6";

  /** Dollars per hour of sound, list price of December 2026: Soniox reports no cost. */
  private static final BigDecimal HOUR = new BigDecimal("0.10");

  /** How often it's asked whether it's done, and for how long. */
  static volatile long ASK_MS = 1_000, DONE_MS = 180_000;

  /** Soniox answered with an error. */
  static final class Failed extends IOException {
    /** Soniox has trouble for the moment (HTTP 429, 5xx): asking again may help. */
    final boolean passing;

    Failed(String message) {
      this(message, false);
    }

    Failed(String message, boolean passing) {
      super(message);
      this.passing = passing;
    }
  }

  /** There is a key for it, and Soniox isn't switched off among the live services that take over. */
  static boolean ready(Context c) {
    if (Cloud.on() || TalkAccess.sonioxKey(c).isEmpty()) return false;
    return TalkAccess.which(c, false).equals(TalkAccess.SONIOX) || TalkAccess.backups(c, false).contains(TalkAccess.SONIOX);
  }

  static OpenRouter.Result transcribe(Context c, byte[] wav, List<String> words, OpenRouter.Control control) throws Exception {
    return transcribe(BuildConfig.SONIOX_API, TalkAccess.sonioxKey(c), wav, words, control);
  }

  /** Its text and what it costs. Throws Cancelled when stopped, else with why, in words. */
  static OpenRouter.Result transcribe(String base, String key, byte[] wav, List<String> words, OpenRouter.Control control) throws Exception {
    control.format = "flac";
    control.formatNote = "";
    String file = "", job = "";
    boolean over = false;
    try {
      file = id(ask("upload", "POST", base + "/v1/files", form(Flac.fromWav(wav)), "multipart/form-data; boundary=" + BOUNDARY, key, control));
      JSONObject body = new JSONObject().put("file_id", file).put("model", MODEL.substring(MODEL.indexOf('/') + 1));
      if (!words.isEmpty()) body.put("context", new JSONObject().put("terms", new JSONArray(words)));
      job = id(ask("transcribe", "POST", base + "/v1/transcriptions", body.toString().getBytes(StandardCharsets.UTF_8), "application/json", key, control));
      long until = System.nanoTime() + DONE_MS * 1_000_000;
      for (String state = ""; !state.equals("completed"); ) {
        if (System.nanoTime() > until) throw new Failed("no text after " + DONE_MS / 1000 + " s");
        control.pause(ASK_MS);
        JSONObject r = look("status", base + "/v1/transcriptions/" + job, key, control);
        state = r.optString("status");
        if (state.equals("error")) {
          over = true;
          throw new Failed(r.optString("error_message", r.optString("error_type", "error")));
        }
      }
      over = true;
      JSONObject r = look("text", base + "/v1/transcriptions/" + job + "/transcript", key, control);
      if (!(r.opt("text") instanceof String text)) throw new Failed("no text in the answer");
      return new OpenRouter.Result(text.trim(), price(wav.length - 44L));
    } finally {
      if (!job.isEmpty() && over) forget(base + "/v1/transcriptions/" + job, key);
      if (!file.isEmpty()) forget(base + "/v1/files/" + file, key);
    }
  }

  static BigDecimal price(long bytes) {
    return HOUR.multiply(BigDecimal.valueOf(bytes)).divide(BigDecimal.valueOf(3600L * AudioFiles.BYTES_PER_SECOND), 8, RoundingMode.HALF_UP).stripTrailingZeros();
  }

  /** What went wrong, for the note: "Soniox couldn't do it either: …". */
  static String why(Exception ex) {
    String kind = NetLog.classify(ex), message = String.valueOf(ex.getMessage());
    return ex instanceof Failed || kind.isEmpty() || kind.startsWith("app error") ? message : kind;
  }

  /** An answer that got lost, or that Soniox couldn't give for a moment, is asked for again: no reason to order (and pay) it anew. */
  private static JSONObject look(String what, String url, String key, OpenRouter.Control control) throws Exception {
    for (int lost = 1; ; lost++) {
      try {
        return ask(what, "GET", url, null, "", key, control);
      } catch (IOException ex) {
        if (ex instanceof Failed no && !no.passing || ex instanceof OpenRouter.Cancelled || control.cancelled() || lost > 3) throw ex;
      }
      control.pause(ASK_MS);
    }
  }

  private static JSONObject ask(String what, String method, String url, byte[] body, String type, String key, OpenRouter.Control control) throws Exception {
    if (control.cancelled()) throw new OpenRouter.Cancelled(null);
    return OpenRouter.other("Soniox " + what, method, url, body, type, key, control);
  }

  private static String id(JSONObject r) throws Failed {
    String id = r.optString("id");
    if (!id.matches("[A-Za-z0-9-]{8,64}")) throw new Failed("an answer without an ID");
    return id;
  }

  /** Deleted there, also when the recording was given up. That it couldn't be is in the network log. */
  private static void forget(String url, String key) {
    try {
      OpenRouter.other("Soniox delete", "DELETE", url, null, "", key, new OpenRouter.Control(0));
    } catch (Exception left) {
      /* It goes there by itself after 30 days. */
    }
  }

  private static final String BOUNDARY = "dictate-and-delegate-7d1f0c52b9";

  private static byte[] form(byte[] flac) throws IOException {
    ByteArrayOutputStream out = new ByteArrayOutputStream(flac.length + 300);
    out.write(("--" + BOUNDARY + "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"recording.flac\"\r\nContent-Type: audio/flac\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
    out.write(flac);
    out.write(("\r\n--" + BOUNDARY + "--\r\n").getBytes(StandardCharsets.US_ASCII));
    return out.toByteArray();
  }

  /** Both failed. first: what OpenRouter's failure said. */
  static String both(String first, Exception ex) {
    return first + " " + tr("Soniox couldn't do it either: %1$s", why(ex));
  }
}
