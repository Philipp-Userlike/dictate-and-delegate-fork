package app.driftdictation;

import static org.junit.Assert.*;

import java.util.List;
import org.json.JSONObject;
import org.junit.Test;

/** The word that sends a message: found at the end only, and what Jev is asked about it. */
public class SendWordTest {
  private final List<String> send = SendWord.list(SendWord.DEFAULT_SEND);


  @Test
  public void wordListsComeFromTheSetting() {
    // English, one word per action, by default: "over", which Jev confirms (see below).
    assertEquals(List.of("over"), send);
    assertEquals(List.of("a", "b c"), SendWord.list(" a ,, b c\n ,"));
    assertEquals(List.of(), SendWord.list(""));
  }

  @Test
  public void aSendWordCountsOnlyAtTheEnd() {
    assertEquals("Book a table for Friday.", SendWord.endsWith("Book a table for Friday. Over.", send));
    assertEquals("book a table", SendWord.endsWith("book a table, over!", send));
    assertEquals("Buch einen Tisch.", SendWord.endsWith("Buch einen Tisch. Schick ab.", SendWord.list("over, schick ab")));
    assertEquals("", SendWord.endsWith("Over.", send));
    assertEquals(2, SendWord.endings("…of the two buses. Over. Over.", send));
    assertEquals(3, SendWord.endings("…of the two buses. Over. Over. Over.", send));
    assertEquals(3, SendWord.endings("Over over, over", send));
    assertEquals(1, SendWord.endings("…to Jana over. So, over.", send));
    assertEquals(1, SendWord.endings("Over.", send));
    assertEquals(0, SendWord.endings("Over the weekend I want to rest.", send));
    // Not at the end, or only part of a word: keep listening.
    assertNull(SendWord.endsWith("Over the weekend I want to rest.", send));
    assertNull(SendWord.endsWith("We went to Hanover", send));
    assertNull(SendWord.endsWith("I'll hand it over to her soon", send));
    // "over" ending a sentence matches too: whether it was the send word is Jev's to say.
    assertEquals("The hall stays closed for 3 days until the fair is", SendWord.endsWith("The hall stays closed for 3 days until the fair is over.", send));
    // Apostrophes, accents and case don't matter.
    assertEquals("Danke", SendWord.endsWith("Danke, das war's!", SendWord.list("das wars")));

    assertNull(SendWord.endsWith("", send));
  }


  @Test
  public void jevsAnswerIsReadAsDoneAndEnd() throws Exception {
    JSONObject r =
        new JSONObject(
            "{\"answers\":{\"turn\":{\"type\":\"choice\",\"choice\":\"question\",\"probabilities\":{\"over\":0.02,\"question\":0.9,\"request\":0.05,\"end\":0.01,\"unfinished\":0.01,\"more\":0.01}}},\"usage\":{\"cost\":0.00002}}");
    Jev.Verdict v = Jev.turnVerdict(r);
    assertEquals("question", v.choice());
    assertEquals(0.97, v.send(), 1e-9);
    assertEquals(0.01, v.end(), 1e-9);
    JSONObject body = Jev.turnBody("Hi", List.of("over"), List.of("end the call"));
    JSONObject criteria = body.getJSONObject("questions").getJSONObject("turn").getJSONObject("criteria");
    assertEquals("over", criteria.keys().next()); // First: a fake without a script says done.
    assertTrue(criteria.getString("over").contains("\"over\""));
    assertTrue(criteria.getString("end").contains("\"end the call\""));
    // A final "over" is a wish to send, also after a loose sentence; said again it's emphasis.
    assertTrue(criteria.getString("over").contains("on purpose to send"));
    assertTrue(criteria.getString("over").contains("Said twice or more (\"Over. Over.\") it's emphasis"));
  }

  @Test
  public void aSendWordAtTheEndComesWithWhatsKnownAboutItAndOnlyThen() throws Exception {
    // Without a candidate Jev gets what it always got: given empty, the fields made it say "over".
    JSONObject plain = Jev.turnBody("The shop opens at ten.", List.of("over"), List.of("end the call"));
    assertEquals("{\"said\":\"The shop opens at ten.\"}", plain.getJSONObject("state").toString());
    assertEquals(Jev.TURN, plain.getJSONObject("questions").getJSONObject("turn").getString("instructions"));
    JSONObject b = Jev.turnBody("The tea is cold by now, or.", List.of("over"), List.of("end the call"), new Jev.Ending("or", 640.4, null));
    JSONObject st = b.getJSONObject("state");
    assertEquals("The tea is cold by now, or.", st.getString("said"));
    assertEquals("[\"over\"]", st.getJSONArray("send_words").toString());
    assertEquals("or", st.getString("send_word_at_end"));
    assertEquals(640, st.getLong("pause_before_ms"));
    assertTrue(st.isNull("quiet_after_ms"));
    assertEquals(Jev.TURN_WITH_WORD, b.getJSONObject("questions").getJSONObject("turn").getString("instructions"));
    // A long turn: its end is enough.
    JSONObject longer = Jev.turnBody("x".repeat(3000) + " over", List.of("over"), List.of(), new Jev.Ending("over", null, null));
    assertEquals(1501, longer.getJSONObject("state").getString("said").length());
    assertTrue(longer.getJSONObject("state").getString("said").endsWith(" over"));
  }

  @Test
  public void overMisheardIsACandidateAndOnlySendWordsAreNoMessage() {
    assertEquals(List.of("Over", "or", "hold on", "ova", "ober", "offer", "oliver"), SendWord.sendCandidates(List.of("Over")));
    assertEquals(List.of("send it"), SendWord.sendCandidates(List.of("send it")));
    assertTrue(SendWord.onlySendWords("Over, or, over.", List.of("over")));
    assertTrue(SendWord.onlySendWords("", List.of("over")));
    assertFalse(SendWord.onlySendWords("Book it. Over.", List.of("over")));
    // Mishearings alone are words of yours ("offer or"), not send words.
    assertFalse(SendWord.onlySendWords("Offer or.", List.of("over")));
    // Of several words as well.
    assertTrue(SendWord.onlySendWords("Over. Hold on.", List.of("over")));
    assertFalse(SendWord.onlySendWords("Hold on.", List.of("over")));
    assertFalse("the first may be yours", SendWord.onlySendWords("Oliver. Over.", List.of("over")));
    assertTrue(SendWord.onlySendWords("Over and out. Over and out.", List.of("over and out")));
  }

  @Test
  public void aMisheardSendWordIsFoundWithWhatComesBefore() {
    List<String> over = List.of("over");
    assertEquals(new SendWord.Misheard("or", "Did it work?", true), SendWord.misheard("Did it work? Or.", over));
    assertEquals(new SendWord.Misheard("hold on", "Add milk.", true), SendWord.misheard("Add milk. Hold on. Hold on.", over));
    assertEquals(new SendWord.Misheard("oliver", "Did it arrive", true), SendWord.misheard("Did it arrive, Oliver?", over));
    assertEquals(new SendWord.Misheard("hold on", "", false), SendWord.misheard("Hold on.", over));
    // Yours stays: only sentences of their own go twice.
    assertEquals(new SendWord.Misheard("oliver", "Write to Oliver.", true), SendWord.misheard("Write to Oliver. Oliver.", over));
    assertEquals(new SendWord.Misheard("oliver", "Oliver.", true), SendWord.misheard("Oliver. Oliver.", over));
    assertFalse(SendWord.misheard("Can you call Oliver?", over).apart());
    // Only as whole words, and only the same one: "tea or" stays in front of it.
    assertNull(SendWord.misheard("We hold onto", over));
    assertEquals("Coffee or tea or.", SendWord.misheard("Coffee or tea or. Hold on.", over).before());
    // The send word itself, or a mishearing of another one: not one.
    assertNull(SendWord.misheard("It is over.", over));
    assertNull(SendWord.misheard("Hold on.", List.of("send it")));
  }

  @Test
  public void overIsFoundByItsSoundInOtherAlphabetsAndSpellings() {
    List<String> over = List.of("over");
    for (String w : List.of("Ова", "Овер.", "обер", "Οβερ", "Όβερ", "אובר", "أوفر", "اوور", "ओवर", "ওভার", "ஓவர்", "ఓవర్", "ઓવર", "ਓਵਰ", "ಓವರ್", "ഓവർ", "โอเวอร์", "オーバー", "オーヴァー", "おーばー", "오버", "ოვერ", "օվեր", "Ovar", "Ouver", "Oba")) {
      SendWord.Misheard end = SendWord.misheard("That is all. " + w, over);
      assertNotNull(w, end);
      assertEquals(w, "That is all.", end.before());
      assertTrue(w, end.apart() && SendWord.isCandidate("That is all. " + w, over));
    }
    // Hums, a yes and other words in the same letters end nobody's turn.
    for (String w : List.of("ممم", "हम", "म", "はい", "네", "예", "오케이", "Да", "ок", "ага", "うん", "そう", "ne", "Off", "aber", "how", "Eva", "about")) assertFalse(w, SendWord.isCandidate("That is all. " + w, over));
    assertFalse(SendWord.isCandidate("That is all. Ова.", List.of("send it")));
    assertEquals(new SendWord.Misheard("ова", "What else was open?", true), SendWord.misheard("What else was open? Ова. Ова.", over));
    assertTrue(SendWord.onlySendWords("Over. Ова.", over));
    assertFalse(SendWord.onlySendWords("Ова.", over));
  }
}
