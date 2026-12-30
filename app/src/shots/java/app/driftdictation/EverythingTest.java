package app.driftdictation;

import static org.junit.Assert.*;

import android.content.Context;
import android.content.SharedPreferences;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

/** A full report that waits goes to the service it was made for, or to none. */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35, application = UpgradeTest.Phone.class)
public class EverythingTest {
  private Context app;

  @Before
  public void start() throws Exception {
    app = RuntimeEnvironment.getApplication();
    for (int a = 0; a < Assistants.COUNT; a++) Link.drop(app, a);
    link("127.0.0.1", "http://127.0.0.1:9/one");
  }

  /** As Link.connect stores it, without its look whether the service is there. */
  private void link(String host, String base) throws Exception {
    Link.drop(app, 1);
    new Vault(app).put(Assistants.key(1, "linkAddress"), base + "/#key");
    app.getSharedPreferences("settings", 0).edit().putString(Assistants.key(1, Link.HOST), host).putString(Assistants.key(1, "linkAccepts"), "report files").commit();
    assertEquals(base, Link.need(app, 1).at());
  }

  @Test
  public void itWaitsForItsServiceAndNeverGoesToAnother() throws Exception {
    Everything.prepare(app, 1, false);
    assertTrue(Everything.waiting(app));
    assertNotNull("nothing is there", Everything.send(app, true));
    assertTrue("it still waits", Everything.waiting(app));
    assertEquals(1, Everything.to(app));
    link("127.0.0.1", "http://127.0.0.1:9/two"); // Replaced, and the app was killed before it could forget the report.
    assertNotNull(Everything.send(app, true));
    assertFalse("it's gone, not sent", Everything.waiting(app));
    assertTrue(NetLog.report("", NetLog.read()).contains("another link now"));
  }

  @Test
  public void oneFromAnOlderVersionStillWaitsForTheFirst() throws Exception {
    Everything.prepare(app, 1, false);
    SharedPreferences p = app.getSharedPreferences("everything", 0);
    p.edit().remove("at").commit();
    assertNotNull(Everything.send(app, true));
    assertTrue(Everything.waiting(app));
  }
}
