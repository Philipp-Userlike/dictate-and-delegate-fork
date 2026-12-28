package app.driftdictation;

import static org.junit.Assert.*;

import java.math.BigDecimal;
import java.util.List;
import org.json.JSONObject;
import org.junit.Test;

public class JevTest {
  final List<String> templates = List.of("Apartment application", "Weekly update");

  @Test
  public void theRequestOnlyAsksForTheTemplate() throws Exception {
    JSONObject all = Jev.body("Ada, use my weekly update", templates);
    assertEquals(Jev.MODEL, all.getString("model"));
    assertEquals("Ada, use my weekly update", all.getJSONObject("state").getString("dictation"));
    JSONObject q = all.getJSONObject("questions");
    // Nothing about refining by itself or who gets it: only which template it names.
    assertEquals(1, q.length());
    JSONObject options = q.getJSONObject("template").getJSONObject("criteria");
    assertEquals("choice", q.getJSONObject("template").getString("type"));
    assertEquals(3, options.length());
    assertEquals(Jev.TEMPLATE_NONE, options.getString("none"));
    assertTrue(options.getString("Weekly update").contains("\"Weekly update\""));
    // No templates: nothing to ask.
    assertEquals(0, Jev.body("x", List.of()).getJSONObject("questions").length());
  }

  @Test
  public void aMishearingGetsItsOwnQuestion() throws Exception {
    List<String> over = List.of("over");
    String did = "Did it work? Or", add = "Add milk to the list. Hold on. Hold on.";
    JSONObject or = Jev.misheardBody(did, SendWord.misheard(did, over));
    assertEquals(did, or.getJSONObject("state").getString("said"));
    assertEquals(1, or.getJSONObject("questions").length());
    assertEquals(Jev.LAST_OR, or.getJSONObject("questions").getJSONObject("last_word").getString("instructions"));
    JSONObject hold = Jev.misheardBody(add, SendWord.misheard(add, over));
    assertEquals("Add milk to the list.", hold.getJSONObject("state").getString("before"));
    assertEquals("hold on", hold.getJSONObject("state").getString("last_word"));
    assertEquals(Jev.LAST_WORD, hold.getJSONObject("questions").getJSONObject("last_word").getString("instructions"));
    assertEquals(3, hold.getJSONObject("questions").getJSONObject("last_word").getJSONObject("criteria").length());
    // A long turn: its end is enough.
    String longer = "x".repeat(3000) + ". Hold on.";
    assertEquals(1501, Jev.misheardBody(longer, SendWord.misheard(longer, over)).getJSONObject("state").getString("before").length());
    // "over" itself: the turn question, as always.
    JSONObject own = Jev.turnBody("Did it work? Over", over, List.of(), new Jev.Ending("Over", 300.0, null)).getJSONObject("questions");
    assertTrue(own.has("turn") && own.length() == 1);
  }

  private static Jev.Verdict last(String answer) throws Exception {
    return Jev.misheardVerdict(new JSONObject("{\"answers\": {\"last_word\": " + answer + "}}"));
  }

  @Test
  public void aMishearingSendsOnlyWhenJevSaysItWasTheSendWord() throws Exception {
    Jev.Verdict own = last("{\"choice\": \"own_word\", \"probabilities\": {\"send_word\": 0.1, \"own_word\": 0.9}}");
    assertEquals("unfinished", own.choice());
    assertEquals(0.1, own.send(), 1e-9);
    assertEquals("more", last("{\"choice\": \"busy\", \"probabilities\": {\"send_word\": 0.2, \"busy\": 0.8}}").choice());
    Jev.Verdict word = last("{\"choice\": \"send_word\", \"probabilities\": {\"send_word\": 0.8}}");
    assertEquals("over", word.choice());
    assertEquals(0.8, word.send(), 1e-9);
    // Just under the line, or its choice without numbers.
    assertTrue(last("{\"choice\": \"send_word\", \"probabilities\": {\"send_word\": 0.59}}").send() < Jev.SEND_AT);
    assertEquals(1, last("{\"choice\": \"send_word\"}").send(), 1e-9);
    // No answer: an error the recording shows, never sent.
    assertThrows(IllegalStateException.class, () -> last("null"));
  }

  @Test
  public void theTemplateIsReadAndUnknownsIgnored() throws Exception {
    JSONObject r =
        new JSONObject(
            "{\"answers\": {\"template\": {\"type\": \"choice\", \"choice\": \"Weekly update\", \"confidence\": 0.9},"
                + " \"chief\": {\"type\": \"noul\", \"noul\": 0.99}}, \"usage\": {\"cost\": 1.9404e-05}}");
    Jev.Answers a = Jev.parse(r, templates);
    assertEquals("Weekly update", a.template());
    assertEquals(0, new BigDecimal("0.000019404").compareTo(a.cost()));
    assertEquals("Weekly update", Jev.detail(a));

    // "none", a name the user doesn't have, a missing answer: no template.
    Jev.Answers b = Jev.parse(new JSONObject("{\"answers\": {\"template\": {\"choice\": \"Invoice\"}}}"), templates);
    assertEquals("", b.template());
    assertNull(b.cost());
    assertEquals("", Jev.detail(b));
    assertEquals("", Jev.parse(new JSONObject("{}"), templates).template());
  }
}
