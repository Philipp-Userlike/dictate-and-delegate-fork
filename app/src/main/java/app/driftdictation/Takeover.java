package app.driftdictation;

import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.BooleanSupplier;
import java.util.function.Function;
import java.util.function.UnaryOperator;

/**
 * Which live service writes in a recording: the chosen one, or, when that one doesn't work, its
 * backup. A refused one is out until fresh(); when a connection just keeps failing, the two take
 * turns until one works.
 */
final class Takeover {
  /** After this many failed tries in a row the other one is tried. */
  static final int TRIES = 3;
  /** Refusals that are about the key or its account: whatever runs with the same key is refused, too. */
  private static final Set<String> OF_THE_KEY = Set.of("key_refused", "key_limit", "service_no_credit", "no_key", SpeechLine.HELD);

  /** Another one than the chosen one writes, and why. */
  record StandIn(String chosen, String now, String code, String detail) {}

  /** What a service said when it was left. */
  record Refusal(String service, String code, String detail) {}

  private final Function<Boolean, List<String>> services;
  private final BooleanSupplier translating;
  private final UnaryOperator<String> key;
  private List<String> plain, translated;
  private final Set<String> refused = new HashSet<>();
  /** For each service, why it was last given up. */
  private final Map<String, Refusal> whys = new HashMap<>();
  private boolean other;
  /** The chosen one, and the one asked last. */
  private String first = "", now = "";

  /** services(translating): the chosen one and, if there is one, its backup, as set right now; translating: whether this recording is being translated; key: what a service runs with. */
  Takeover(Function<Boolean, List<String>> services, BooleanSupplier translating, UnaryOperator<String> key) {
    this.services = services;
    this.translating = translating;
    this.key = key;
    fresh();
  }

  /** The chosen one is tried first again. The settings are read only here: a change counts from the next start, resume or new network on. */
  synchronized void fresh() {
    plain = services.apply(false);
    translated = services.apply(true);
    refused.clear();
    whys.clear();
    other = false;
    first = now = "";
  }

  private List<String> both() {
    List<String> all = translating.getAsBoolean() ? translated : plain;
    if (!all.get(0).equals(first)) {
      first = all.get(0);
      other = false;
    }
    return all;
  }

  /** The service for the next connection. */
  synchronized String next() {
    return now = pick(both());
  }

  private String pick(List<String> all) {
    List<String> can = all.stream().filter(s -> !refused.contains(s)).toList();
    return can.isEmpty() ? all.get(0) : can.get(other && can.size() > 1 ? 1 : 0);
  }

  /** A connection failed; true: another service gets the next one. refusal: this one said no for good; tries: failed in a row. */
  synchronized boolean instead(String code, String detail, boolean refusal, int tries) {
    List<String> all = both();
    String left = writes(), its = key.apply(left);
    Refusal why = new Refusal(left, code, detail);
    if (refusal) {
      whys.put(left, why);
      refused.add(left);
      if (OF_THE_KEY.contains(code)) for (String s : all) if (key.apply(s).equals(its)) refused.add(s);
      if (refused.containsAll(all)) return false;
    } else {
      // OpenRouter sets credit aside for each live connection and frees it only after a while: a service with another key doesn't wait for that, one with the same key would be refused, too.
      if (code.equals(SpeechLine.HELD) ? all.stream().allMatch(s -> key.apply(s).equals(its)) : tries < TRIES) return false;
      if (!all.contains(left)) return true; // Translating was switched on or off meanwhile: the others didn't fail.
      other = !other;
    }
    if (pick(all).equals(left)) return false;
    whys.put(left, why);
    return true;
  }

  /** The one asked last. */
  synchronized String writes() {
    return now.isEmpty() ? both().get(0) : now;
  }

  /** Null while the chosen one writes. */
  synchronized StandIn standIn() {
    String chosen = both().get(0);
    Refusal why = whys.get(chosen);
    return why == null || now.equals(chosen) ? null : new StandIn(chosen, now, why.code, why.detail);
  }

  /** What each one that refused said. */
  synchronized List<Refusal> refusals() {
    return both().stream().filter(s -> refused.contains(s) && whys.containsKey(s)).map(whys::get).toList();
  }
}
