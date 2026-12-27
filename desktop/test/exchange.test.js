'use strict';
// Port of OpenRouterDropTest.java: connections that break off, on real sockets. What is tried again is
// only what can't have been run (and paid) already.
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');
const { OpenRouter, KEY, Busy } = require('../src/core/openrouter');
const { Control, Cancelled, Dropped, dropped, LIMITS } = require('../src/core/exchange');
const { MemoryVault } = require('../src/core/store');
const { sleep, waitFor } = require('../src/core/util');

/** A server that gets each connection with its number: serve(n, socket, whole), whole: once a whole request is there. */
async function fake(t, serve) {
  const sockets = new Set();
  const server = net.createServer((s) => {
    sockets.add(s);
    s.on('error', () => {});
    const n = f.connections++;
    let got = Buffer.alloc(0), missing = -1, done;
    const whole = new Promise((r) => (done = r));
    s.whole = whole;
    s.on('data', (d) => {
      if (missing < 0) {
        got = Buffer.concat([got, d]);
        const end = got.indexOf('\r\n\r\n');
        if (end < 0) return;
        missing = Number(/content-length: *(\d+)/i.exec(got.toString('latin1', 0, end))[1]) - (got.length - end - 4);
      } else missing -= d.length;
      if (missing <= 0) done();
    });
    serve(n, s, whole);
  });
  const f = { connections: 0 };
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    for (const s of sockets) s.destroy();
    server.close();
  });
  f.client = new OpenRouter({ vault: new MemoryVault({ [KEY]: 'k' }), baseUrl: `http://127.0.0.1:${server.address().port}/api/v1`, retryMs: 1, noConnectionMs: [1, 1, 1] });
  f.post = (body, control) => f.client.call('/audio/transcriptions', body, control);
  return f;
}

const answer = (s, json, status = 200, extra = '') => s.end(`HTTP/1.1 ${status} X\r\nContent-Type: application/json\r\n${extra}Content-Length: ${Buffer.byteLength(json)}\r\nConnection: close\r\n\r\n${json}`);
const SMALL = { model: 'a/b', input_audio: { data: 'A'.repeat(20_000) } },
  // About 1 MB, like a recording's chunk.
  CHUNK = { model: 'a/b', input_audio: { data: 'A'.repeat(1_000_000) } },
  // Much more than the sockets' buffers hold, so an upload nobody reads hangs.
  BIG = { model: 'a/b', input_audio: { data: 'A'.repeat(30_000_000) } };

/** A limit for one test. */
function limit(t, name, value) {
  const was = LIMITS[name];
  LIMITS[name] = value;
  t.after(() => (LIMITS[name] = was));
}

test('aResetBeforeAnyAnswerIsTriedAgainOnANewConnection', async (t) => {
  const f = await fake(t, async (n, s, whole) => {
    if (n === 0) return void s.once('data', () => s.resetAndDestroy()); // a little of the upload, then gone
    await whole;
    answer(s, '{"text":"hello"}');
  });
  assert.equal((await f.post(BIG)).text, 'hello');
  assert.equal(f.connections, 2);
});

test('aSmallRequestResetRightAfterItWentOutIsTriedAgain', async (t) => {
  const f = await fake(t, async (n, s, whole) => {
    await whole;
    if (n === 0) s.resetAndDestroy();
    else answer(s, '{"text":"hello"}');
  });
  assert.equal((await f.post(SMALL)).text, 'hello');
  assert.equal(f.connections, 2);
});

// Unlike Android's: a recording's part has a connection of its own, so a break after it went out can't be an idle one's.
test('aRecordingsPartThatWentOutWholeIsNotTriedAgain', async (t) => {
  const f = await fake(t, async (n, s, whole) => {
    await whole;
    await sleep(100);
    s.resetAndDestroy();
  });
  await assert.rejects(f.post(CHUNK));
  assert.equal(f.connections, 1);
});

test('aConnectionThatKeepsBreakingIsTriedFiveTimesInAll', async (t) => {
  const f = await fake(t, async (n, s, whole) => {
    await whole;
    s.resetAndDestroy();
  });
  await assert.rejects(f.post(SMALL), Dropped);
  // The first try, one at once on a new connection, then after each of the three waits.
  assert.equal(f.connections, 5);
});

test('aResetLongAfterTheRequestWentOutIsNotTriedAgain', async (t) => {
  limit(t, 'DROP_MS', 100);
  const f = await fake(t, async (n, s, whole) => {
    await whole;
    await sleep(400); // the model is working
    s.resetAndDestroy();
  });
  await assert.rejects(f.post(SMALL));
  assert.equal(f.connections, 1);
});

test('aResetAfterTheAnswerStartedIsNotTriedAgain', async (t) => {
  const f = await fake(t, async (n, s, whole) => {
    await whole;
    s.write('HTTP/1.1 200 OK\r\nContent-Length: 500\r\n\r\n{"text":');
    await sleep(50);
    s.resetAndDestroy();
  });
  await assert.rejects(f.post(SMALL));
  assert.equal(f.connections, 1);
});

test('anUploadThatHangsIsGivenUpAndTriedAgain', async (t) => {
  limit(t, 'STALL_MS', 400);
  const f = await fake(t, async (n, s, whole) => {
    if (n === 0) return void s.pause(); // The mobile connection went dead: nobody reads any more.
    await whole;
    answer(s, '{"text":"hello"}');
  });
  assert.equal((await f.post(BIG)).text, 'hello');
  assert.equal(f.connections, 2);
});

test('triesStopWhenTheTimeIsUp', async (t) => {
  const f = await fake(t, async (n, s, whole) => {
    await whole;
    s.resetAndDestroy();
  });
  f.client.noConnectionMs = [200, 200, 200, 200, 200];
  const began = Date.now();
  await assert.rejects(f.post(SMALL, new Control(500)));
  // The first, one at once, then two after 200 ms each: a third wait would end past 500 ms.
  assert.ok(f.connections >= 2 && f.connections <= 4, 'connections ' + f.connections);
  assert.ok(Date.now() - began < 1500);
});

test('cancelDuringAnUploadIsNeverTriedAgain', async (t) => {
  const f = await fake(t, (n, s) => void s.pause());
  const control = new Control(90_000), told = [];
  control.onRetry((attempt, wait, why) => told.push(why));
  const r = assert.rejects(f.post(BIG, control), Cancelled);
  await waitFor(() => f.connections === 1);
  await sleep(100);
  control.cancel();
  await r;
  assert.equal(f.connections, 1);
  assert.deepEqual(told, []);
});

test('cancelEndsAWaitBeforeTheNextTry', async (t) => {
  const f = await fake(t, async (n, s, whole) => {
    await whole;
    s.resetAndDestroy();
  });
  f.client.noConnectionMs = [10_000, 10_000];
  const control = new Control(90_000), waits = [], began = Date.now();
  control.onRetry((attempt, wait) => {
    waits.push(wait);
    if (wait > 0) setTimeout(() => control.cancel(), 20);
  });
  await assert.rejects(f.post(SMALL, control), Cancelled);
  assert.ok(Date.now() - began < 3000);
  assert.deepEqual(waits, [0, 10_000]);
});

// Stop trying after the request went out whole: the answer still comes (it may be charged).
test('stopTryingAfterTheUploadKeepsTheAnswer', async (t) => {
  const control = new Control(90_000);
  const f = await fake(t, async (n, s, whole) => {
    await whole;
    await sleep(100);
    control.cancel();
    await sleep(100); // the model is working
    answer(s, '{"text":"kept"}');
  });
  assert.equal((await f.post(CHUNK, control)).text, 'kept');
  assert.ok(control.cancelled());
  assert.equal(f.connections, 1);
});

test('onlyBrokenConnectionsBeforeAnAnswerCount', () => {
  const now = 10_000_000, broke = (code) => Object.assign(new Error('x'), { code });
  assert.ok(dropped(broke('ECONNRESET'), 0, 0, now)); // while sending
  assert.ok(dropped(broke('EPIPE'), 0, 0, now));
  assert.ok(dropped(broke('ECONNRESET'), 0, now - 190, now)); // 190 ms after sending
  assert.ok(!dropped(broke('ECONNRESET'), 0, now - LIMITS.DROP_MS - 1, now)); // the model may run
  assert.ok(!dropped(broke('ECONNRESET'), 200, now, now)); // an answer had started
  // Timeouts are never a broken connection: the model may have run.
  assert.ok(!dropped(Object.assign(new Error('x'), { name: 'TimeoutError' }), 0, 0, now));
  assert.ok(!dropped(new Error('The model provider had a problem (HTTP 502).'), 0, 0, now));
});

test('aBusyAnswerCarriesWhatTheProviderSaid', async (t) => {
  const said = '{"error":{"message":"Provider returned error","code":429,"metadata":{"provider_name":"Azure","raw":"Rate limit is exceeded. Try again in 7 seconds."}}}';
  const f = await fake(t, async (n, s, whole) => {
    await whole;
    answer(s, said, 429, 'Retry-After: 7\r\n');
  });
  const control = Object.assign(new Control(10_000), { busyTries: 0 }); // the transcription switches models itself
  await assert.rejects(f.post(SMALL, control), (ex) => {
    assert.ok(ex instanceof Busy);
    assert.deepEqual([ex.status, ex.retryAfterMs], [429, 7000]);
    assert.ok(ex.message.includes('HTTP 429 too many requests from Azure: Provider returned error (Rate limit is exceeded. Try again in 7 seconds.)'), ex.message);
    return true;
  });
  assert.equal(f.connections, 1);
});

test('aServerErrorIsBusyToo', async (t) => {
  const f = await fake(t, async (n, s, whole) => {
    await whole;
    if (n === 0) answer(s, '{"error":{"message":"upstream down"}}', 502);
    else answer(s, '{"text":"hello"}');
  });
  assert.equal((await f.post(SMALL, new Control(20_000))).text, 'hello');
  assert.equal(f.connections, 2);
});
