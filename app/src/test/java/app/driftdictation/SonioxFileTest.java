package app.driftdictation;

import static org.junit.Assert.*;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.math.BigDecimal;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

/** A file written down with the user's own Soniox key: the four steps, what goes wrong, and that nothing stays there. */
public class SonioxFileTest {
  private static final String FILE = "aaaaaaaa-1", JOB = "bbbbbbbb-1";
  private ServerSocket server;
  private String base;
  private long ask, done;
  private final List<String> asked = new CopyOnWriteArrayList<>();
  private volatile int trouble;
  private volatile String fails = "", state = "completed", key = "", order = "";
  private volatile boolean flac;
  private int looks;

  @Before
  public void start() throws Exception {
    ask = SonioxFile.ASK_MS;
    done = SonioxFile.DONE_MS;
    SonioxFile.ASK_MS = 2;
    server = new ServerSocket(0, 50, InetAddress.getLoopbackAddress());
    ServerSocket at = server;
    Thread t = new Thread(() -> {
      while (!at.isClosed())
        try {
          Socket c = at.accept();
          new Thread(() -> answer(c)).start();
        } catch (IOException over) {
          /* The test is over. */
        }
    });
    t.setDaemon(true);
    t.start();
    base = "http://127.0.0.1:" + server.getLocalPort();
  }

  /** One request per connection. */
  private void answer(Socket c) {
    try (c) {
      InputStream in = c.getInputStream();
      StringBuilder head = new StringBuilder();
      while (head.indexOf("\r\n\r\n") < 0) {
        int b = in.read();
        if (b < 0) return;
        head.append((char) b);
      }
      java.util.regex.Matcher length = java.util.regex.Pattern.compile("(?i)content-length: (\\d+)").matcher(head), auth = java.util.regex.Pattern.compile("(?i)authorization: (.+)\r").matcher(head);
      byte[] body = length.find() ? in.readNBytes(Integer.parseInt(length.group(1))) : new byte[0];
      key = auth.find() ? auth.group(1) : "";
      String what = head.substring(0, head.indexOf(" HTTP/"));
      asked.add(what);
      String out = "{}";
      if (what.equals("POST /v1/files")) {
        flac = new String(body, StandardCharsets.ISO_8859_1).contains("fLaC");
        out = "{\"id\":\"" + FILE + "\"}";
      } else if (what.equals("POST /v1/transcriptions")) {
        order = new String(body, StandardCharsets.UTF_8);
        out = "{\"id\":\"" + JOB + "\",\"status\":\"queued\"}";
      } else if (what.endsWith("/transcript")) out = "{\"text\":\" By Soniox. \"}";
      else if (what.startsWith("GET")) out = "{\"status\":\"" + (looks++ < 1 ? "processing" : state) + "\",\"error_message\":\"the file is broken\"}";
      String status = "200 OK";
      if (what.startsWith("GET") && trouble-- > 0) {
        status = "503 Service Unavailable";
        out = "{\"message\":\"busy\"}";
      } else if (what.equals(fails)) {
        status = "402 Payment Required";
        out = "{\"status_code\":402,\"error_type\":\"billing\",\"message\":\"Balance exhausted.\",\"request_id\":\"1f\"}";
      } else if (what.startsWith("DELETE")) {
        status = "204 No Content";
        out = "";
      }
      c.getOutputStream().write(("HTTP/1.1 " + status + "\r\nContent-Type: application/json\r\nConnection: close\r\n" + (out.isEmpty() ? "" : "Content-Length: " + out.length() + "\r\n") + "\r\n" + out).getBytes(StandardCharsets.UTF_8));
      c.getOutputStream().flush();
    } catch (IOException gone) {
      /* The app gave up. */
    }
  }

  @After
  public void stop() throws Exception {
    server.close();
    SonioxFile.ASK_MS = ask;
    SonioxFile.DONE_MS = done;
  }

  private OpenRouter.Result write() throws Exception {
    ByteArrayOutputStream pcm = new ByteArrayOutputStream();
    for (int i = 0; i < 16_000; i++) {
      pcm.write(i % 251);
      pcm.write(i / 40 % 2 == 0 ? 10 : -10);
    }
    return SonioxFile.transcribe(base, "s", AudioFiles.wav(pcm.toByteArray()), List.of("Quarzbach"), new OpenRouter.Control(1000));
  }

  @Test
  public void aFileIsWrittenDownAndNothingStaysThere() throws Exception {
    OpenRouter.Result r = write();
    assertEquals("By Soniox.", r.text());
    assertEquals(0, new BigDecimal("0.00002778").compareTo(r.cost()));
    assertTrue(flac);
    assertEquals("Bearer s", key);
    JSONObject o = new JSONObject(order);
    assertEquals("stt-async-v6", o.getString("model"));
    assertEquals(FILE, o.getString("file_id"));
    assertEquals("Quarzbach", o.getJSONObject("context").getJSONArray("terms").getString(0));
    assertTrue(asked.containsAll(List.of("DELETE /v1/files/" + FILE, "DELETE /v1/transcriptions/" + JOB)));
  }

  @Test
  public void whatSonioxSaysIsSaidAndTheFileGoes() {
    fails = "POST /v1/transcriptions";
    SonioxFile.Failed ex = assertThrows(SonioxFile.Failed.class, this::write);
    assertTrue(ex.getMessage(), ex.getMessage().contains("402") && ex.getMessage().endsWith(": Balance exhausted.") && SonioxFile.why(ex).equals(ex.getMessage()));
    assertTrue(asked.contains("DELETE /v1/files/" + FILE));
    fails = "";
    state = "error";
    assertEquals("the file is broken", assertThrows(SonioxFile.Failed.class, this::write).getMessage());
  }

  @Test
  public void troubleForAMomentOrdersNothingAnew() throws Exception {
    trouble = 3;
    assertEquals("By Soniox.", write().text());
    assertEquals(1, asked.stream().filter("POST /v1/transcriptions"::equals).count());
  }

  @Test
  public void itDoesntWaitForever() {
    state = "processing";
    SonioxFile.DONE_MS = 60;
    assertThrows(SonioxFile.Failed.class, this::write);
    assertTrue(asked.contains("DELETE /v1/files/" + FILE));
  }

  @Test
  public void withoutAConnectionThatIsTheReason() throws Exception {
    server.close();
    Exception ex = assertThrows(Exception.class, this::write);
    assertEquals("connection refused", SonioxFile.why(ex));
  }
}
