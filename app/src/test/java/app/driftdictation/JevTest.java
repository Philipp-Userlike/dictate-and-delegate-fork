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
  public void theSendWordQuestionGetsWhatComesBeforeIt() throws Exception {
    JSONObject b = Jev.sendWordBody("Wait until the show is", "over");
    assertEquals(Jev.MODEL, b.getString("model"));
    assertEquals("Wait until the show is", b.getJSONObject("state").getString("before"));
    JSONObject q = b.getJSONObject("questions").getJSONObject("send_word");
    assertTrue(q.getString("instructions").contains("end every message with the word \"over\""));
    assertEquals(2, q.getJSONObject("criteria").length());
    assertFalse(Jev.sendWordBody("x", "send it").toString().contains("%s"));
    // A long turn: its end is enough.
    assertEquals(1501, Jev.sendWordBody("x".repeat(3000), "over").getJSONObject("state").getString("before").length());
  }

  @Test
  public void theSendWordVerdictIsItsProbability() throws Exception {
    Jev.Verdict v =
        Jev.sendWordVerdict(
            new JSONObject(
                "{\"answers\": {\"send_word\": {\"choice\": \"send_word\", \"probabilities\": {\"send_word\": 0.8, \"own_word\": 0.2}}}, \"usage\": {\"cost\": 0.00003}}"));
    assertEquals(0.8, v.send(), 1e-9);
    assertEquals(0, new BigDecimal("0.00003").compareTo(v.cost()));
    // No answer: an error the recording shows, never sent.
    assertThrows(Exception.class, () -> Jev.sendWordVerdict(new JSONObject("{\"answers\": {}}")));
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
