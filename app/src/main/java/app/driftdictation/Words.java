package app.driftdictation;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/** Counting and comparing spoken words. */
final class Words {
  private Words() {}

  /** Lowercase words without punctuation. */
  static List<String> of(String text) {
    List<String> out = new ArrayList<>();
    for (String w : (text == null ? "" : text).toLowerCase(Locale.ROOT).replace('’', '\'').split("[^\\p{L}\\p{M}\\p{N}'-]+")) if (!w.isEmpty() && !w.equals("-") && !w.equals("'")) out.add(w);
    return out;
  }

  /** Is this the beginning of what was there, with nothing changed but its end taken away? */
  static boolean begins(String was, String now) {
    List<String> a = of(was), b = of(now);
    if (b.isEmpty() || b.size() > a.size()) return false;
    int last = b.size() - 1;
    // Its last word may be half there again.
    return a.subList(0, last).equals(b.subList(0, last)) && (a.get(last).equals(b.get(last)) ? b.size() < a.size() : a.get(last).startsWith(b.get(last)));
  }

  /** Does it say all of what was there, and perhaps more? Its last word may have been half there. */
  static boolean goesOn(String was, String now) {
    List<String> a = of(was), b = of(now);
    if (a.isEmpty() || b.size() < a.size()) return false;
    int last = a.size() - 1;
    return a.subList(0, last).equals(b.subList(0, last)) && b.get(last).startsWith(a.get(last));
  }

  /** Words longer than one letter. In scripts without spaces, two characters count as a word. */
  static int real(String text) {
    int n = 0;
    for (String w : of(text)) {
      if (w.codePoints().anyMatch(c -> Character.isIdeographic(c) || c >= 0x3040 && c <= 0x30ff)) n += (w.length() + 1) / 2;
      else if (w.length() > 1) n++;
    }
    return n;
  }

  private static final Set<String> REACTIONS =
      new HashSet<>(
          Arrays.asList(
              ("sí si ah aha ajá aja ahá mhm mmhm mmhmm mhmm mm mmm hm hmm hmmm uh uhm um umm huh uh-huh mm-hmm mhm-hmm okay ok oke okey okei "
                      + "vale claro ya yeah yes yep yup ja jaja jo joa genau achso ach so oh oh-oh eh ehm äh ähm öhm ahja ahh ohh oui ouais "
                      + "d'accord daccord evet tamam hı hıhı right sure exacto exactamente bueno vale-vale cierto verdad stimmt klar gut "
                      + "sì certo esatto sim pois tak tak dobrze да ага угу так")
                  .split("\\s+")));

  /** "Sí", "Mhm", "Okay, genau": what a listener says while someone else talks. */
  static boolean isReaction(String text) {
    List<String> w = of(text);
    return !w.isEmpty() && w.size() <= 3 && REACTIONS.containsAll(w);
  }

  /**
   * What the microphone heard is what the phone is just reading aloud: most of its words are in it, and no
   * two in a row are somebody's own. The second condition is there because the phone's voice and yours can arrive mixed in one text.
   * unfinished: live text, whose last word may be half of one.
   */
  static boolean echo(String heard, String read, boolean unfinished) {
    List<String> h = of(heard);
    if (h.isEmpty() || read.isEmpty()) return false;
    Set<String> there = new HashSet<>(of(read));
    return h.stream().filter(there::contains).count() >= 0.7 * h.size() && ownInARow(h, of(read), unfinished) < 2;
  }

  /**
   * The most words in a row that don't come from what is read. A word comes from it if it stands next to the
   * same neighbour there, or has more than three letters and is in it. A short word alone (no, you, the) is in
   * almost every text and says nothing. Numbers and single letters are written in other words than they are heard
   * ("5.6.3", "z.B."): what stands in their place, until the next word that comes from it, isn't counted.
   */
  private static int ownInARow(List<String> heard, List<String> read, boolean unfinished) {
    Set<String> there = new HashSet<>(read), pairs = new HashSet<>();
    for (int i = 1; i < read.size(); i++) pairs.add(read.get(i - 1) + " " + read.get(i));
    int most = 0, row = 0;
    boolean excused = false;
    for (int i = 0; i < heard.size(); i++) {
      String w = heard.get(i);
      boolean paired = i > 0 && pairs.contains(heard.get(i - 1) + " " + w) || i + 1 < heard.size() && pairs.contains(w + " " + heard.get(i + 1));
      boolean cut = unfinished && i == heard.size() - 1 && read.stream().anyMatch(x -> x.startsWith(w));
      boolean its = paired || cut || w.length() > 3 && there.contains(w);
      if (its) excused = false;
      else if (row == 0 && !excused && i > 0 && writtenOtherwise(heard, i, read)) excused = true;
      row = its || excused ? 0 : row + 1;
      most = Math.max(most, row);
    }
    return most;
  }

  /** Whether a number or a single letter is read where this word was heard: after the same one or two words. */
  private static boolean writtenOtherwise(List<String> heard, int i, List<String> read) {
    for (int j = 0; j + 1 < read.size(); j++) {
      if (!read.get(j).equals(heard.get(i - 1)) || i > 1 && (j == 0 || !read.get(j - 1).equals(heard.get(i - 2)))) continue;
      String next = read.get(j + 1);
      if (next.length() == 1 || next.codePoints().anyMatch(Character::isDigit)) return true;
    }
    return false;
  }

  /** "14:05". */
  static String clockTime(long ms) {
    java.time.LocalTime d = java.time.LocalTime.ofInstant(java.time.Instant.ofEpochMilli(ms), java.time.ZoneId.systemDefault());
    return String.format(java.util.Locale.ROOT, "%02d:%02d", d.getHour(), d.getMinute());
  }
}
