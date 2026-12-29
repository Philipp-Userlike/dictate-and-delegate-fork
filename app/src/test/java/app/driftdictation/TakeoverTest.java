package app.driftdictation;

import static org.junit.Assert.*;

import java.util.List;
import java.util.Map;
import org.junit.Test;

/** Which live service writes when one doesn't work. */
public class TakeoverTest {
  private static final Map<String, String> KEYS = Map.of("soniox", "a", "inworld", "b", "scribe", "b");

  private static Takeover who(String... both) {
    return new Takeover(t -> List.of(both), () -> false, KEYS::get);
  }

  @Test
  public void aRefusedServiceIsReplacedAtOnceAndForGood() {
    Takeover t = who("soniox", "inworld");
    assertEquals("soniox", t.next());
    assertNull(t.standIn());
    assertTrue(t.instead("service_no_credit", "x", true, 0));
    assertEquals("inworld", t.next());
    assertEquals(new Takeover.StandIn("soniox", "inworld", "service_no_credit", "x"), t.standIn());
    // A connection that breaks later doesn't bring the refused one back.
    assertFalse(t.instead("offline", "x", false, 3));
    assertEquals("inworld", t.next());
    // Both refused: nothing takes over any more, until it is tried from the start.
    assertFalse(t.instead("key_refused", "x", true, 0));
    t.fresh();
    assertEquals("soniox", t.next());
    assertNull(t.standIn());
  }

  @Test
  public void aServiceThatKeepsFailingTakesTurnsWithTheOther() {
    Takeover t = who("soniox", "inworld");
    t.next();
    assertFalse(t.instead("provider_down", "x", false, 1));
    assertFalse(t.instead("provider_down", "x", false, 2));
    assertTrue(t.instead("provider_down", "x", false, 3));
    assertEquals("inworld", t.next());
    assertTrue(t.instead("offline", "x", false, 4));
    assertEquals("soniox", t.next());
    assertNull(t.standIn());
    // The one that takes over says no for good: it stays with the chosen one.
    t.instead("offline", "x", false, 5);
    t.next();
    assertTrue(t.instead("provider_refused", "x", true, 0));
    assertEquals("soniox", t.next());
    assertFalse(t.instead("offline", "x", false, 9));
  }

  @Test
  public void theSameKeyIsRefusedForBoth() {
    Takeover t = who("scribe", "inworld");
    t.next();
    assertFalse(t.instead("key_limit", "x", true, 0));
    assertFalse("the credit is set aside for both", t.instead("credit_held", "x", false, 1));
    t = who("scribe", "inworld");
    t.next();
    assertFalse("however often", t.instead("credit_held", "x", false, 9));
    t = who("scribe", "inworld");
    t.next();
    assertTrue("that was about the service", t.instead("provider_refused", "x", true, 0));
    assertEquals("inworld", t.next());
  }

  @Test
  public void creditThatIsSetAsideDoesntHoldUpAnotherKey() {
    Takeover t = who("scribe", "soniox");
    t.next();
    assertTrue(t.instead("credit_held", "x", false, 1));
    assertEquals("soniox", t.next());
  }

  @Test
  public void withoutABackupNothingTakesOver() {
    Takeover t = who("soniox");
    t.next();
    assertFalse(t.instead("service_no_credit", "x", true, 0));
    assertFalse(t.instead("offline", "x", false, 7));
    assertEquals("soniox", t.next());
    assertNull(t.standIn());
  }

  @Test
  public void bothSayWhyTheyRefused() {
    Takeover t = who("inworld", "soniox");
    t.next();
    assertTrue(t.instead("key_refused", "x", true, 0));
    t.next();
    assertFalse(t.instead("service_no_credit", "y", true, 0));
    assertEquals(List.of(new Takeover.Refusal("inworld", "key_refused", "x"), new Takeover.Refusal("soniox", "service_no_credit", "y")), t.refusals());
  }

  @Test
  public void translatingBeginsWithItsOwnChosenOne() {
    boolean[] translating = {false};
    Takeover t = new Takeover(tr -> tr ? List.of("soniox", "scribe") : List.of("mai", "soniox"), () -> translating[0], s -> s);
    t.next();
    assertTrue(t.instead("offline", "x", false, 3));
    assertEquals("soniox", t.next());
    translating[0] = true;
    assertEquals("soniox", t.next());
    assertNull(t.standIn());
  }

  @Test
  public void aSettingChangedMeanwhileCountsFromTheNextStart() {
    java.util.concurrent.atomic.AtomicReference<List<String>> both = new java.util.concurrent.atomic.AtomicReference<>(List.of("soniox", "inworld"));
    Takeover t = new Takeover(tr -> both.get(), () -> false, s -> s);
    both.set(List.of("mai"));
    assertEquals("soniox", t.next());
    t.fresh();
    assertEquals("mai", t.next());
  }

  @Test
  public void translatingSwitchedOnWhileItFailsBlamesNobodyElse() {
    boolean[] translating = {false};
    Takeover t = new Takeover(tr -> tr ? List.of("soniox", "scribe") : List.of("mai", "soniox"), () -> translating[0], s -> s);
    t.next();
    translating[0] = true;
    assertTrue(t.instead("offline", "x", false, 3));
    assertEquals("soniox", t.next());
  }
}
