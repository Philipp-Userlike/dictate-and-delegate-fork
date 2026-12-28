package app.driftdictation;

import android.content.Context;
import java.math.BigDecimal;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import org.json.JSONObject;

/**
 * Jev, TypeSafe's decision model through OpenRouter (POST /api/alpha/decisions). After a
 * dictation it answers one question, only when there are saved templates: which one the dictation
 * names, for a Refine the user taps. It never decides where a dictation goes or that Refine starts:
 * the user does, on the panel. In hands-free calls it says whether a turn is done. Jev never sees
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

  // ------------------------------------------------------------------ the send word: is the turn done?

  /**
   * What Jev hears about the end of what you said: the send-word candidate at the very end (as
   * heard: "or" may be "over"; "" none), the silence before it and the quiet since (null: not known).
   */
  record Ending(String candidate, Double pauseBeforeMs, Double quietAfterMs) {
    static final Ending NONE = new Ending("", null, null);
  }

  /**
   * Jev's answer: where you are (over, question, request, end, unfinished, more), how sure it is that
   * the turn is done and that you want to end, and what asking cost (null unknown).
   */
  record Verdict(String choice, double send, double end, BigDecimal cost) {}

  /** At this probability a send word counts as one. */
  static final double SEND_AT = 0.6;

  /**
   * The hands-free question: where the speaker is at a pause, one choice with its reason. The send
   * word is judged from its context, not by rules on its spelling or punctuation, which change with
   * the speech model. The examples are made up, so a test set from real calls
   * (desktop/scripts/qa/turn-eval.js) measures how this generalizes.
   */
  static final String TURN =
      "The speaker talks to their AI assistant on a hands-free phone call. This is everything"
          + " they've said in this turn so far, and they just paused. Which describes where they are?";

  /** The same, when the last word may be a send word: what's known about it. */
  static final String TURN_WITH_WORD =
      TURN
          + " They send a turn by saying a send word (\"send_words\") as the very last word; the speech model may"
          + " write it oddly (\"or\", \"Ova\", any punctuation). \"send_word_at_end\" is that last word,"
          + " \"pause_before_ms\" the silence before it and \"quiet_after_ms\" the silence since (null: unknown).";

  /** The choices, in this order: the first ones mean the turn is done. */
  static final String[] TURN_CHOICES = {"over", "question", "request", "end", "unfinished", "more"};

  static String turnCriterion(String choice, List<String> sendWords, List<String> endWords) {
    return switch (choice) {
      case "over" ->
          "Ends with a cue that this turn is finished and can go: " + quoted(sendWords, "\"over\"")
              + " (also mis-heard, like \"…ship it on Monday, or.\" or \"…still there, Ova?\"), \"send it\", \"go ahead\","
              + " \"that's it\", \"that's all\". The speaker says it on purpose to send, so it counts even when what"
              + " came before rambles or trails off (\"Well, over.\"). Said twice or more (\"Over. Over.\") it's"
              + " emphasis: they're surely done.";
      case "question" -> "Has fully asked a question and is now waiting for the answer.";
      case "request" -> "Has said a complete request, instruction or statement and is clearly finished with it.";
      case "end" ->
          "Wants to end the whole call: " + quoted(endWords, "\"end the call\"") + ", \"hang up\", \"bye\", \"talk later\".";
      case "unfinished" ->
          "Stopped in the middle of a sentence or thought: the last sentence is cut off. Also when its last"
              + " word looks like a send word but belongs to an unfinished phrase whose next words are missing"
              + " (\"…then we hand over\", \"…we have authority over\", \"…I keep saying over\", \"…do it today or\").";
      default ->
          "Is still thinking aloud, listing, or has announced more to come (\"and also\", \"first\","
              + " \"wait\", \"let me think\").";
    };
  }

  /**
   * Asked instead when the turn ends only with how the send word may be misheard: was it the send
   * word? The turn question isn't asked as well: with it, Jev took no "or" or "hold on" for the send
   * word. A real "or" and a real "hold on" break off in different ways, so "or" has its own question.
   * scripts/qa/send-word-check.js measures both on made-up turns.
   */
  static final String LAST_OR =
      "The speaker talks to their AI assistant on a hands-free call. They end every message by"
          + " saying \"over\", and the speech model often writes that \"over\" as \"or\". \"said\" ends with \"or\","
          + " and then it was quiet. Did they say \"over\" there, or were they about to name another"
          + " possibility?";

  static final Map<String, String> OR_CRITERIA =
      criteria(
          "send_word",
          "It was \"over\": the last sentence before it is finished, and no other possibility is missing"
              + " from it. Remarks, instructions, answers and open questions (what, why, how, when) end like"
              + " this (\"I'll try it later. Or.\", \"That sounds good, or.\", \"Who left the light on? Or.\").",
          "own_word",
          "They were about to name another possibility and broke off: the last sentence before the \"or\""
              + " is a yes-or-no question or offers something to choose from (\"Should we go today or\", \"Is it"
              + " broken? Or\", \"Maybe at six, or\", \"On Monday or on Tuesday or\").");

  static final String LAST_WORD =
      "The speaker talks to their AI assistant on a hands-free call and ends every message by"
          + " saying \"over\". The speech model often writes that \"over\" as something else. \"before\" is what"
          + " they said, \"last_word\" what the speech model wrote for the very last thing they said. Judge"
          + " \"before\" together with \"last_word\": which is it?";

  static final Map<String, String> WORD_CRITERIA =
      criteria(
          "send_word",
          "\"before\" is a finished message by itself: a question, a request, an answer or a remark that"
              + " lacks nothing, and \"last_word\" makes no sense as a part of it. It is their \"over\" (\"Put it"
              + " on the list.\" + \"hold on\", \"What did they answer?\" + \"hold on\", \"That sounds good\" +"
              + " \"Oliver\").",
          "own_word",
          "\"last_word\" belongs to the sentence in \"before\", which needs it (\"I'm meeting\" + \"Oliver\","
              + " \"She told me to\" + \"hold on\", \"They made us an\" + \"offer\").",
          "busy",
          "The speaker stops for a moment and hasn't finished: \"before\" is cut off in the middle (\"Book"
              + " it for, um\"), says that something is happening around them or that they are about to look"
              + " for, fetch or check something themselves (\"Someone's at the door\", \"I'll look at the"
              + " letter\"), takes back what they just said (\"No, that's not right\"), or only tells the"
              + " assistant to wait or stop (\"Wait\", \"Stop\").");

  /** In the order given: Jev reads them in it. */
  private static Map<String, String> criteria(String... choices) {
    Map<String, String> m = new LinkedHashMap<>();
    for (int i = 0; i < choices.length; i += 2) m.put(choices[i], choices[i + 1]);
    return m;
  }

  /** The most a verdict says for sending below that: under SEND_AT. */
  static final double NOT_SENT = 0.5;

  private static String quoted(List<String> words, String fallback) {
    StringBuilder s = new StringBuilder();
    for (String w : words) if (!w.isBlank()) s.append(s.length() == 0 ? "" : ", ").append('"').append(w.trim()).append('"');
    return s.length() == 0 ? fallback : s.toString();
  }

  /** The end of what was said is enough to judge it, and keeps the request small. */
  static final int SAID_CHARS = 1500;

  static JSONObject turnBody(String said, List<String> sendWords, List<String> endWords) throws Exception {
    return turnBody(said, sendWords, endWords, Ending.NONE);
  }

  /** ending: the send-word candidate at the very end and the pauses around it (Ending.NONE: none). */
  static JSONObject turnBody(String said, List<String> sendWords, List<String> endWords, Ending ending) throws Exception {
    JSONObject criteria = new JSONObject();
    for (String c : TURN_CHOICES) criteria.put(c, turnCriterion(c, sendWords, endWords));
    JSONObject state = new JSONObject().put("said", end(said));
    boolean word = ending != null && !ending.candidate().isEmpty();
    // The send-word fields go in only when there is a candidate. Sent empty, they made Jev pick
    // "over" for turns without a send word (4 of 6 such pauses in the test set were sent).
    if (word) {
      org.json.JSONArray words = new org.json.JSONArray();
      for (String w : sendWords == null || sendWords.isEmpty() ? List.of("over") : sendWords) words.put(w);
      state.put("send_words", words)
          .put("send_word_at_end", ending.candidate())
          .put("pause_before_ms", ending.pauseBeforeMs() == null ? JSONObject.NULL : (Object) Math.round(ending.pauseBeforeMs()))
          .put("quiet_after_ms", ending.quietAfterMs() == null ? JSONObject.NULL : (Object) Math.round(ending.quietAfterMs()));
    }
    JSONObject questions =
        new JSONObject()
            .put("turn", new JSONObject().put("type", "choice").put("instructions", word ? TURN_WITH_WORD : TURN).put("criteria", criteria));
    return new JSONObject().put("model", MODEL).put("state", state).put("questions", questions);
  }

  /** The request when the turn ends with heard, a send word only as it may be misheard (SendWord.misheard). */
  static JSONObject misheardBody(String said, SendWord.Misheard heard) throws Exception {
    boolean or = heard.word().equals("or");
    JSONObject state =
        or ? new JSONObject().put("said", end(said)) : new JSONObject().put("before", end(heard.before())).put("last_word", heard.word());
    JSONObject criteria = new JSONObject();
    for (Map.Entry<String, String> c : (or ? OR_CRITERIA : WORD_CRITERIA).entrySet()) criteria.put(c.getKey(), c.getValue());
    JSONObject question =
        new JSONObject().put("type", "choice").put("instructions", or ? LAST_OR : LAST_WORD).put("criteria", criteria);
    return new JSONObject().put("model", MODEL).put("state", state).put("questions", new JSONObject().put("last_word", question));
  }

  private static String end(String text) {
    return text.length() > SAID_CHARS ? "…" + text.substring(text.length() - SAID_CHARS) : text;
  }

  /**
   * The answer to misheardBody as a turnVerdict: "over" and done when it was the send word, else what
   * the speaker is at ("unfinished": their own word, "more": they stopped for a moment).
   */
  static Verdict misheardVerdict(JSONObject response) {
    JSONObject answers = response.optJSONObject("answers");
    JSONObject last = answers == null ? null : answers.optJSONObject("last_word");
    if (last == null) throw new IllegalStateException("Jev gave no answer");
    JSONObject p = last.optJSONObject("probabilities");
    String choice = last.optString("choice");
    double word = p != null ? p.optDouble("send_word", 0) : choice.equals("send_word") ? last.optDouble("confidence", 1) : 0;
    BigDecimal cost = OpenRouter.cost(response);
    if (word >= SEND_AT) return new Verdict("over", Math.min(1, word), 0, cost);
    return new Verdict(choice.equals("busy") ? "more" : "unfinished", Math.min(NOT_SENT, word), 0, cost);
  }

  /**
   * Jev's answer: its choice, the probability the turn is done (over, question and request
   * together) and that the call should end.
   */
  static Verdict turnVerdict(JSONObject response) {
    JSONObject answers = response.optJSONObject("answers");
    JSONObject turn = answers == null ? null : answers.optJSONObject("turn");
    if (turn == null) throw new IllegalStateException("Jev gave no answer");
    JSONObject p = turn.optJSONObject("probabilities");
    String choice = turn.optString("choice");
    double send, end;
    if (p != null) {
      send = p.optDouble("over", 0) + p.optDouble("question", 0) + p.optDouble("request", 0);
      end = p.optDouble("end", 0);
    } else { // Only the choice: as sure as it says.
      double c = turn.optDouble("confidence", 1);
      send = choice.equals("over") || choice.equals("question") || choice.equals("request") ? c : 0;
      end = choice.equals("end") ? c : 0;
    }
    return new Verdict(choice, Math.min(1, send), end, OpenRouter.cost(response));
  }

  /** Hands-free: asks Jev whether the turn is done; throws when it fails or is slower than TIMEOUT_MS. */
  static Verdict turn(Context context, String said, List<String> sendWords, List<String> endWords, Ending ending)
      throws Exception {
    boolean word = ending != null && !ending.candidate().isEmpty();
    SendWord.Misheard heard = word ? SendWord.misheard(said, sendWords == null || sendWords.isEmpty() ? List.of("over") : sendWords) : null;
    OpenRouter openRouter = new OpenRouter(context);
    if (heard != null) return misheardVerdict(openRouter.decide(misheardBody(said, heard), TIMEOUT_MS));
    return turnVerdict(openRouter.decide(turnBody(said, sendWords, endWords, ending), TIMEOUT_MS));
  }

  /** Asks Jev which template the dictation names; throws when it fails or takes longer than TIMEOUT_MS. */
  static Answers ask(Context context, String dictation, List<String> templates) throws Exception {
    JSONObject r = new OpenRouter(context).decide(body(dictation, templates), TIMEOUT_MS);
    return parse(r, templates);
  }
}
