package app.driftdictation;

import android.content.Context;
import java.math.BigDecimal;
import java.util.List;
import java.util.Locale;
import org.json.JSONObject;

/**
 * Jev, TypeSafe's decision model through OpenRouter (POST /api/alpha/decisions). After a
 * dictation it answers one question, only when there are saved templates: which one the dictation
 * names, for a Refine the user taps. It never decides where a dictation goes or that Refine starts:
 * the user does, on the panel. In a recording it says whether the send word was meant to send. Jev never sees
 * question names, so the instructions and criteria carry all the meaning; scripts/qa/jev-check.py
 * checks them on labelled examples and reads them from this file.
 */
final class Jev {
  static final String MODEL = "~typesafe/jev-latest", NAME = "Jev";

  /** Slower than this and nothing is decided; the buttons still work. */
  static final int TIMEOUT_MS = 3000;

  static final String NONE = "none";

  static final String TEMPLATE =
      "Which of the speaker's saved templates does the dictation ask to use? The speaker names"
          + " it, for example \"use my apartment application\".";
  static final String TEMPLATE_NONE = "The dictation doesn't ask for any of the saved templates.";
  static final String TEMPLATE_OPTION = "The speaker asks to use their saved template \"%s\".";

  /** What Jev answered: the template the dictation names ("" for none), and the cost. */
  record Answers(String template, BigDecimal cost) {}

  /** The request: the dictation as state, and the template question over the template names. */
  static JSONObject body(String dictation, List<String> templates) throws Exception {
    JSONObject questions = new JSONObject();
    JSONObject options = new JSONObject().put(NONE, TEMPLATE_NONE);
    for (String name : templates)
      if (!name.equalsIgnoreCase(NONE)) options.put(name, String.format(Locale.ROOT, TEMPLATE_OPTION, name));
    if (options.length() > 1)
      questions.put(
          "template",
          new JSONObject().put("type", "choice").put("instructions", TEMPLATE).put("criteria", options));
    return new JSONObject()
        .put("model", MODEL)
        .put("state", new JSONObject().put("dictation", dictation))
        .put("questions", questions);
  }

  /** Reads the answer; anything missing or unreadable counts as no template. */
  static Answers parse(JSONObject response, List<String> templates) {
    JSONObject answers = response.optJSONObject("answers");
    if (answers == null) answers = new JSONObject();
    String template = "";
    JSONObject t = answers.optJSONObject("template");
    if (t != null)
      for (String name : templates)
        if (name.equals(t.optString("choice"))) template = name;
    return new Answers(template, OpenRouter.cost(response));
  }

  /** For Activity: the template it named, "" for none. */
  static String detail(Answers a) {
    return a.template();
  }

  // ------------------------------------------------------------------ the send word: was it meant to send?

  /** How sure Jev is that the word was meant to send, and what asking cost (null unknown). */
  record Verdict(double send, BigDecimal cost) {}

  /**
   * Asked when what you said ends with the send word: the word that sends, or a word of the sentence?
   * Jev gets only what comes before it: a sentence that lacks nothing without the word was sent with it.
   * scripts/qa/send-word-check.js measures it on made-up sentences.
   */
  static final String SEND_WORD =
      "The speaker talks to their AI assistant on a hands-free call. They end every message with the word"
          + " \"%s\", as on a radio: it sends the message. \"before\" is what a speech model wrote down before their"
          + " last word, which was \"%s\", and then it was quiet. Did this \"%s\" send the message, or was it a word"
          + " of their sentence?";

  static final String MEANT =
      "It sent the message: \"before\" makes sense without another word. Also when it is short, rambling,"
          + " badly transcribed or trails off, and always when it ends with a full stop or a question mark (\"Put"
          + " it on the list.\", \"Next one\", \"So yeah, I guess that is, um\", \"and what about the other one\", \"you"
          + " can post it\").";
  static final String OWN_WORD =
      "A word of the sentence: without \"%s\", \"before\" is broken off or means something else. Something is"
          + " over or they ask if it is; somebody comes, falls, stays or goes over; they start, think, hand, turn"
          + " or move something over; or they talk about the word itself (\"Wait until the show is\", \"Do we have"
          + " to start all\", \"My sister came\", \"It should react when I say\", \"Did you hear me say\").";

  /** At this probability it was the send word. */
  static final double SEND_AT = 0.45;

  /** The end of what was said is enough to judge it, and keeps the request small. */
  static final int SAID_CHARS = 1500;

  /** before: what was said without the send word at its end. */
  static JSONObject sendWordBody(String before, String word) throws Exception {
    JSONObject criteria = new JSONObject().put("send_word", MEANT).put("own_word", OWN_WORD.replace("%s", word));
    JSONObject question = new JSONObject().put("type", "choice").put("instructions", SEND_WORD.replace("%s", word)).put("criteria", criteria);
    String end = before.length() > SAID_CHARS ? "…" + before.substring(before.length() - SAID_CHARS) : before;
    return new JSONObject()
        .put("model", MODEL)
        .put("state", new JSONObject().put("before", end))
        .put("questions", new JSONObject().put("send_word", question));
  }

  static Verdict sendWordVerdict(JSONObject response) throws Exception {
    double send = response.getJSONObject("answers").getJSONObject("send_word").getJSONObject("probabilities").getDouble("send_word");
    return new Verdict(send, OpenRouter.cost(response));
  }

  /** Was the send word after this meant to send? Throws when it fails or is slower than TIMEOUT_MS. */
  static Verdict meant(Context context, String before, String word) throws Exception {
    return sendWordVerdict(new OpenRouter(context).decide(sendWordBody(before, word), TIMEOUT_MS));
  }

  /** Asks Jev which template the dictation names; throws when it fails or takes longer than TIMEOUT_MS. */
  static Answers ask(Context context, String dictation, List<String> templates) throws Exception {
    JSONObject r = new OpenRouter(context).decide(body(dictation, templates), TIMEOUT_MS);
    return parse(r, templates);
  }
}
