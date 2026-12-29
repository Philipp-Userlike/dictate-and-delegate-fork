package app.driftdictation;

import android.content.SharedPreferences;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * The send word: said at the end, it sends what you said so far, once Jev agrees it was meant to
 * (ChatSession). Here are the settings and the matching: whole words, and what the live
 * text wrote instead.
 */
final class SendWord {
  private SendWord() {}

  /** Settings: the words, the voice that reads aloud, and how long a voice model may take. */
  static final String SEND_WORDS = "hfSendWords", VOICE = "hfVoice", VOICE_WAIT_MS = "hfVoiceWaitMs";

  /**
   * One English word by default; the setting may hold several, comma-separated. "over" is also
   * ordinary speech ("until the concert is over"), so it only sends once Jev says you're done.
   */
  static final String DEFAULT_SEND = "over";

  /**
   * Listens for the send word where the live text ends with something else (ChatSession.listenAgain),
   * with the send words as its hint. Fixed, whatever model writes your texts: with that hint
   * gpt-transcribe wrote an "over" where there was only a mumble.
   */
  static final String LISTENS = "microsoft/mai-transcribe-2.5";

  static List<String> words(SharedPreferences prefs, String key, String fallback) {
    return list(prefs.getString(key, fallback));
  }

  /**
   * A voice model slower than this to send a reply's audio is given up for Android's voice:
   * Kokoro sometimes took 13 s. ElevenLabs answers in about half a second.
   */
  /** With a second request after 1 s (Voice), Android's voice is a rare last resort. */
  static final int DEFAULT_VOICE_WAIT_MS = 3000;

  static int voiceWaitMs(SharedPreferences prefs) {
    return Math.max(500, Math.min(60_000, prefs.getInt(VOICE_WAIT_MS, DEFAULT_VOICE_WAIT_MS)));
  }

  /** "over, send ,  senden" → [over, send, senden]: comma- or line-separated, blanks dropped. */
  static List<String> list(String setting) {
    List<String> out = new ArrayList<>();
    for (String w : (setting == null ? "" : setting).split("[,\\n]"))
      if (!normalize(w).isEmpty()) out.add(w.trim());
    return out;
  }

  // ------------------------------------------------------------------ keywords (unit-tested)

  /** Lower case, accents and punctuation gone, single spaces: "Das war's!" → "das wars". */
  static String normalize(String s) {
    String n = Normalizer.normalize(s == null ? "" : s, Normalizer.Form.NFD).replaceAll("\\p{M}", "");
    n = n.toLowerCase(Locale.ROOT).replaceAll("['’`]", "").replaceAll("[^\\p{L}\\p{N}]+", " ");
    return n.trim();
  }

  /**
   * If the text ends with one of the words (a phrase of one or more words, as a whole word, case,
   * punctuation and accents ignored), the text without it; otherwise null. "Book the table. Over."
   * with [over] → "Book the table."
   */
  static String endsWith(String text, List<String> words) {
    String t = text == null ? "" : text;
    String norm = normalize(t);
    for (String w : words) {
      String nw = normalize(w);
      if (nw.isEmpty()) continue;
      if (norm.equals(nw) || norm.endsWith(" " + nw)) return cut(t, nw.split(" ").length);
    }
    return null;
  }

  /**
   * How many times in a row the text ends with one of the words: "…the two buses. Over. Over." with
   * [over] → 2, "…is over." → 1, none → 0. (The text sent keeps all but the last: "the period is
   * over. Over." keeps its sentence.)
   */
  static int endings(String text, List<String> words) {
    int n = 0;
    for (String t = endsWith(text, words); t != null; t = t.isEmpty() ? null : endsWith(t, words)) n++;
    return n;
  }

  /**
   * How the speech models wrote "over" when it was said to send ("…ship it on Monday, or.", "…still
   * there, Ova?", "…to the list. Hold on.", "Did it arrive, Oliver?"). Words at the very end that are
   * one of these don't belong in the message once the send word was heard in the sound (extraWords).
   */
  static final java.util.Map<String, List<String>> HEARD_AS = 
      java.util.Map.of("over", List.of("or", "hold on", "ova", "ober", "offer", "oliver"));

  /**
   * What "over" sounds like in other spellings, also in other alphabets: a live service that guesses the
   * language of a single word writes it in that language's letters ("Ова", "オーバー", "ओवर"). An o or a,
   * then v, b or f, then a vowel or r. Hums and a yes come out in other letters as well ("ممم", "はい"):
   * they sound different and stay in the message. Without accents and vowel signs (soundsLike).
   */
  private static final java.util.Map<String, java.util.regex.Pattern> SOUNDS =
      java.util.Map.of("over", java.util.regex.Pattern.compile(String.join("|",
          "h?(?:o|ou|oh|au)[vb]+[aeou][hr]?", // ova, ovar, ouver, oba
          "[оа]у?[вбф]+[аеэо]р?", // Cyrillic
          "[οω]υ?(?:β|φ|μπ)+[αε]ρ?", // Greek
          "[אעה]ו+[בפו][אה]?ר?", // Hebrew
          "[اأآع]و+[فڤبپو][اهة]?ر?", // Arabic, Persian, Urdu
          "[अआऒओऔ][वबभफ][रॼ]?", // Devanagari, and the other scripts of India (toDevanagari)
          "โอเ?[วบฟ][อา]*ร?", // Thai
          "[オお][ーウう]*(?:ヴ[ァア]?|ファ|[バばワわ])[ーァアあ]*", // Japanese
          "[오어]우?[버바벌]", // Korean
          "ო[ვბფ][ეა]რ?", // Georgian
          "[օո]ւ?[վբֆ][եէա]ր?"))); // Armenian

  private static final java.util.regex.Pattern LAST = java.util.regex.Pattern.compile("([\\p{L}\\p{M}\\p{N}]+)[^\\p{L}\\p{M}\\p{N}]*$");

  /** The scripts of India have their letters in the same order, 128 apart. */
  private static String toDevanagari(String s) {
    StringBuilder b = new StringBuilder();
    for (char c : s.toCharArray()) b.append(c >= 0x980 && c <= 0xd7f ? (char) (0x900 + (c & 0x7f)) : c);
    return b.toString();
  }

  /** Without accents and vowel signs. */
  private static String withoutMarks(String s) {
    return Normalizer.normalize(Normalizer.normalize(s, Normalizer.Form.NFD).replaceAll("\\p{M}+", ""), Normalizer.Form.NFC);
  }

  /** The text's last word when it sounds like one of the send words, as it stands there in lower case; otherwise null. */
  static String soundsLike(String text, List<String> words) {
    java.util.regex.Matcher m = LAST.matcher(Normalizer.normalize(text == null ? "" : text, Normalizer.Form.NFC));
    if (!m.find()) return null;
    String word = m.group(1).toLowerCase(Locale.ROOT);
    String bare = toDevanagari(word.matches(".*[ぁ-ヿ가-힣].*") ? word : withoutMarks(word));
    for (String w : words) {
      java.util.regex.Pattern sound = SOUNDS.get(normalize(w));
      if (sound != null && sound.matcher(bare).matches()) return word;
    }
    return null;
  }

  /** The send words and how each may come out of the speech model, but for those only their sound tells (soundsLike). */
  static List<String> sendCandidates(List<String> words) {
    List<String> out = new java.util.ArrayList<>();
    for (String w : words) {
      out.add(w);
      out.addAll(HEARD_AS.getOrDefault(normalize(w), List.of()));
    }
    return out;
  }

  /**
   * Nothing but send words ("Over, over, over", also with a mishearing among them: "Over, or"):
   * never a message of its own. It has to begin with one: in "Offer or" or "Oliver. Over." the first
   * word may be yours.
   */
  static boolean onlySendWords(String text, List<String> words) {
    List<String> all = sendCandidates(words);
    if (normalize(text).isEmpty()) return true;
    boolean exact = false;
    for (String t = text; !normalize(t).isEmpty(); ) {
      exact = endsWith(t, words) != null;
      String sound = soundsLike(t, words), rest = endsWith(t, all);
      t = rest == null && sound != null ? endsWith(t, List.of(sound)) : rest;
      if (t == null) return false;
    }
    return exact;
  }

  /**
   * What may be a misheard send word at the end, in lower case, the text before it, and whether
   * punctuation sets it apart from that.
   */
  record Misheard(String word, String before, boolean apart) {}

  /**
   * What the text ends with, when that is only how a send word may be misheard; otherwise null.
   * "before" keeps its punctuation: "Did it work?" isn't "Did it work". Said twice as sentences of
   * their own ("Add milk. Hold on. Hold on."), both are gone from it; "Write to Oliver. Oliver."
   * keeps yours.
   */
  static Misheard misheard(String text, List<String> words) {
    if (endsWith(text, words) != null) return null;
    List<String> all = new java.util.ArrayList<>();
    for (String c : sendCandidates(words)) all.add(normalize(c));
    String sound = soundsLike(text, words);
    if (sound != null) all.add(sound);
    for (String c : all) {
      List<String> word = List.of(c);
      if (endsWith(text, word) == null) continue;
      String t = text.trim(), before = endsWith(t, word);
      boolean apart = sentenceEnd(before) || t.substring(before.length()).matches("(?s)\\s*[,;:–—-].*");
      for (String b = endsWith(before, word); b != null && sentenceEnd(b); b = endsWith(b, word)) before = b;
      return new Misheard(word.get(0), before, apart);
    }
    return null;
  }

  private static boolean sentenceEnd(String s) {
    return !s.isEmpty() && ".?!…".indexOf(s.charAt(s.length() - 1)) >= 0;
  }

  /**
   * How many words at the end of the text are what the live text wrote for the send word. heard: how
   * the accurate model wrote the last seconds of the same sound, with the send word at its end. They
   * are a known mishearing, and the text without them ends as heard does before the send word (at most
   * one word may differ). Otherwise 0: better a word too many than one of yours lost.
   */
  static int extraWords(String text, String heard, List<String> words) {
    Misheard m = misheard(text, words);
    if (m == null) return 0;
    String before = endsWith(heard, words);
    for (String b = endsWith(before, words); b != null && (b.isEmpty() || sentenceEnd(b)); b = endsWith(b, words)) before = b;
    List<String> known = last(split(before), COMPARED), all = split(text), without = split(m.before());
    int extra = all.size() - without.size();
    if (known.isEmpty()) return m.apart() || m.before().isEmpty() ? extra : 0;
    int off = distance(known, last(without, known.size()));
    return off <= 1 && off < distance(known, last(all, known.size())) ? extra : 0;
  }

  private static final int COMPARED = 4;

  private static List<String> split(String text) {
    String t = normalize(text);
    return t.isEmpty() ? List.of() : List.of(t.split(" "));
  }

  private static List<String> last(List<String> words, int n) {
    return words.subList(Math.max(0, words.size() - n), words.size());
  }

  /** How many words have to be changed, added or taken away to get from one to the other. */
  private static int distance(List<String> a, List<String> b) {
    int[] row = new int[b.size() + 1];
    for (int j = 0; j <= b.size(); j++) row[j] = j;
    for (int i = 1; i <= a.size(); i++) {
      int[] next = new int[b.size() + 1];
      next[0] = i;
      for (int j = 1; j <= b.size(); j++)
        next[j] = Math.min(Math.min(row[j], next[j - 1]) + 1, row[j - 1] + (a.get(i - 1).equals(b.get(j - 1)) ? 0 : 1));
      row = next;
    }
    return row[b.size()];
  }

  /** The last n words of the text, as endsWith compares them. */
  static String lastWords(String text, int n) {
    return String.join(" ", last(split(text), n));
  }

  /** The text without its last n words, and without the punctuation left before them. */
  static String cut(String text, int n) {
    if (n == 0) return text.trim();
    String t = text.replaceAll("[^\\p{L}\\p{M}\\p{N}]+$", "");
    for (int i = 0; i < n; i++) {
      t = t.replaceAll("[\\p{L}\\p{M}\\p{N}'’`]+$", "");
      if (i < n - 1) t = t.replaceAll("[^\\p{L}\\p{M}\\p{N}]+$", "");
    }
    return t.replaceAll("[\\s,;:–—-]+$", "").trim();
  }
}
