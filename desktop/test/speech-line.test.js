'use strict';
// Port of SpeechLineTest.java: the connection of a recording, against a small WebSocket server that breaks when told to.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { WebSocketServer } = require('ws');
const { SpeechLine, refusal, CHUNK } = require('../src/core/speech-line');
const { Soniox, Scribe, Mai, Inworld, MAI } = require('../src/core/live-speech');
const { sleep, waitFor } = require('../src/core/util');

/** refuse: the HTTP answer instead of a connection; silent: nothing it gets is answered or counted. */
async function lineServer() {
  /** What each connection got: its sound as the numbers of the 100 ms pieces, and its texts. */
  const s = { connections: [], refuse: null, silent: false };
  const wss = new WebSocketServer({ noServer: true, autoPong: false });
  const web = http.createServer();
  web.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    if (s.refuse !== null) return socket.end(s.refuse);
    wss.handleUpgrade(req, socket, head, (ws) => {
      const got = { pieces: [], pings: [], texts: [], socket: ws, say: (text) => ws.send(text) };
      ws.on('error', () => {});
      ws.on('ping', (data) => !s.silent && !got.dead && ws.readyState === 1 && (got.pings.push(Number(data.toString())), ws.pong(data)));
      ws.on('message', (d, binary) => !s.silent && !got.dead && (binary ? got.pieces.push(d.readUInt16LE(0)) : got.texts.push(d.toString())));
      s.connections.push(got);
    });
  });
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  s.url = 'ws://127.0.0.1:' + web.address().port + '/v1/live';
  s.close = () => {
    for (const c of wss.clients) c.terminate();
    web.close();
    web.closeAllConnections();
  };
  return s;
}

const NORMAL = { ...SpeechLine };
let server, line, mai, scribe, events, used, instead, inworld;
const until = (what, ok) => waitFor(ok, 5000, what);
const cost = (service) => used.get(service) || 0;

test.beforeEach(async () => {
  Object.assign(SpeechLine, NORMAL, { RETRY_MS: [50, 100] });
  server = await lineServer();
  [mai, scribe, events, used, instead, inworld] = [false, false, [], new Map(), null, false];
  const tell = (e) => events.push(e);
  line = new SpeechLine(
    {
      speech: () => (inworld ? new Inworld('de') : scribe ? new Scribe('de') : mai ? new Mai() : new Soniox('de', 'es', 2000)),
      url: () => server.url,
      headers: () => ({ Authorization: 'Bearer x' }),
      instead: (...a) => !!instead && instead(...a),
      used: (service, dollars) => (assert.ok(dollars > 0), used.set(service, cost(service) + dollars)),
    },
    {
      partial: (text) => text && tell('partial ' + text),
      line: (l) => tell(`line ${l.text} ${l.voice} ${l.startMs}-${l.endMs}`),
      moreTranslation() {},
      nothing: () => tell('nothing'),
      state: (state, code) => tell('state ' + state + (code ? ' ' + code : '')),
      back: (again) => tell('back ' + again),
      lost: (from, to) => tell(`lost ${from}-${to}`),
      credits: (left) => tell('credits ' + left),
      drained: (complete) => tell('drained ' + complete),
      log() {},
    },
  );
});

test.afterEach(() => {
  line.close();
  Object.assign(SpeechLine, NORMAL);
  server.close();
});

/** count pieces of 100 ms, each full of its number. */
function sound(from, count) {
  for (let k = from; k < from + count; k++) {
    const b = Buffer.alloc(3200);
    for (let i = 0; i < b.length; i += 2) b.writeUInt16LE(k, i);
    line.audio(b, b.length);
  }
}

/** 100 ms with its number at the start, loud or quiet. */
function loudness(n, loud) {
  const b = Buffer.alloc(CHUNK),
    v = loud ? 6000 : 30;
  for (let i = 2; i + 1 < b.length; i += 2) b.writeInt16LE((i / 2) % 16 < 8 ? v : -v, i);
  b.writeUInt16LE(n, 0);
  return b;
}

async function connection(n) {
  await until('connection ' + n, () => server.connections.length >= n);
  const g = server.connections[n - 1];
  await until('hello ' + n, () => g.texts.length > 0);
  return g;
}

const token = (text, fin, start, end) => JSON.stringify({ text, speaker: '1', language: 'de', is_final: fin, start_ms: start, end_ms: end });
const range = (from, to) => Array.from({ length: to - from }, (_, i) => from + i);

function hold(source) {
  const body = JSON.stringify({ error: { code: 402, message: 'Not enough', metadata: { limit_source: source } } });
  server.refuse = 'HTTP/1.1 402 Payment Required\r\nContent-Length: ' + body.length + '\r\n\r\n' + body;
}

test('aBreakLosesNothingAndRepeatsNothing', async () => {
  sound(0, 3); // Said before it's connected.
  line.start();
  const a = await connection(1);
  sound(3, 27);
  await until('all there', () => a.pieces.length === 30);
  assert.deepEqual(a.pieces, range(0, 30));
  a.say('{"tokens":[' + token('Guten Tag.', true, 100, 1900) + ',' + '{"text":"<end>","is_final":true}' + ']}');
  a.say('{"tokens":[' + token('Ich', false, 2200, 2400) + ']}');
  await until('the unfinished words', () => events.includes('partial Ich'));
  a.socket.terminate();
  await until('broken', () => events.includes('state RETRYING offline'));
  sound(30, 10);
  const b = await connection(2);
  sound(40, 5);
  await until('kept and new', () => b.pieces.length > 0 && b.pieces[b.pieces.length - 1] === 44);
  assert.deepEqual(b.pieces, range(19, 45), 'from the end of the last finished line on');
  assert.ok(events.includes('back true'), events.join());
  b.say('{"tokens":[' + token('Ich komme.', true, 300, 900) + ',{"text":"<end>","is_final":true}]}');
  await until('times go on, the voice is a new one', () => events.includes('line Ich komme. 2.1 2200-2800'));
  assert.ok(events.includes('line Guten Tag. 1.1 100-1900'));
});

test('aConnectionThatHeldIsTriedAgainAtOnceAndOneThatDidntWaits', async () => {
  Object.assign(SpeechLine, { RETRY_MS: NORMAL.RETRY_MS, STEADY_MS: 300 });
  const word = '{"tokens":[' + token('Ich', false, 100, 400) + ']}';
  line.start();
  const a = await connection(1);
  a.say(word);
  await until('the first words', () => events.includes('partial Ich'));
  await sleep(400);
  const broken = Date.now();
  a.socket.terminate();
  const b = await connection(2);
  assert.ok(Date.now() - broken < 700, 'at once');
  events.length = 0;
  b.say(word);
  await until('words again', () => events.includes('partial Ich'));
  const again = Date.now();
  b.socket.terminate();
  await connection(3);
  assert.ok(Date.now() - again >= 900, 'after a wait, though it brought words');
});

// Without a pause there's no finished line for long: what isn't heard again is left for the recording, and said.
test('aBreakAfterALongTimeWithoutAPauseLosesNothing', async () => {
  line.start();
  const a = await connection(1);
  sound(0, 420);
  await until('all there', () => a.pieces.length === 420);
  a.say('{"tokens":[' + token('Guten Tag.', true, 100, 1900) + ',' + '{"text":"<end>","is_final":true}' + ']}');
  a.say('{"tokens":[' + token('Ich rede und rede', false, 2200, 41000) + ']}');
  await until('the unfinished words', () => events.includes('partial Ich rede und rede'));
  a.socket.terminate();
  const b = await connection(2);
  await until('sent again', () => b.pieces.length > 0 && b.pieces[b.pieces.length - 1] === 419);
  assert.equal(b.pieces[0], 120, 'the last 30 s are heard again');
  assert.ok(events.includes('lost 1900-12000'), events.join());
});

// Its cost is told while it goes on, and once more at the end; what is sent again after a break is billed again.
test('everyConnectionsCostIsTold', async () => {
  mai = true;
  SpeechLine.COUNT_MS = 100;
  line.start();
  const a = await connection(1);
  sound(0, 100);
  await until('sent', () => a.pieces.length === 100);
  await until("told while it's open", () => Math.abs(cost(MAI) - 10 * 0.54 / 3600) < 1e-7);
  a.socket.terminate();
  const b = await connection(2);
  sound(100, 50);
  await until('sent', () => b.pieces.length > 0 && b.pieces[b.pieces.length - 1] === 149);
  line.close();
  const all = (a.pieces.length + b.pieces.length) / 10 * 0.54 / 3600;
  assert.ok(Math.abs(cost(MAI) - all) < 1e-7);
  line.close();
  assert.ok(Math.abs(cost(MAI) - all) < 1e-7, 'once');
});

test('aRefusedConnectionCostsNothing', async () => {
  server.refuse = 'HTTP/1.1 402 Payment Required\r\nContent-Length: 0\r\n\r\n';
  line.start();
  await until('tried', () => events.some((e) => e.startsWith('state RETRYING')));
  line.close();
  assert.ok(used.size === 0);
});

test('longerAwayThanSoundIsKept', async () => {
  line.start();
  const a = await connection(1);
  sound(0, 10);
  await until('sent', () => a.pieces.length === 10);
  server.refuse = 'HTTP/1.1 503 Down\r\nContent-Length: 0\r\n\r\n';
  a.socket.terminate();
  await until('broken', () => events.includes('state RETRYING offline'));
  sound(10, 1000);
  server.refuse = null;
  const b = await connection(2);
  await until('sent', () => b.pieces.length === 900);
  assert.equal(b.pieces[0], 110);
  assert.ok(events.some((e) => e.startsWith('lost ')), events.join());
});

test('refusedIsNotTriedAgain', async () => {
  const body = '{"error":{"code":"no_credit","message":"Used up"}}';
  server.refuse = 'HTTP/1.1 402 Payment Required\r\nContent-Length: ' + body.length + '\r\n\r\n' + body;
  line.start();
  await until('refused', () => events.includes('state REFUSED no_credit'));
  server.refuse = null;
  sound(0, 5);
  await sleep(300);
  assert.equal(server.connections.length, 0);
  line.resume();
  const a = await connection(1);
  await until('what was said meanwhile', () => a.pieces.length === 5);
  a.say('{"dd":"credits","left":12,"low":true}');
  a.say('{"dd":"error","code":"cloud_limit","message":"Over"}');
  await until('refused in the middle', () => events.includes('state REFUSED cloud_limit') && events.includes('credits 12'));
});

// OpenRouter sets credit aside for each connection: a refusal for that passes, and nothing said meanwhile is lost.
test('creditThatIsSetAsideIsTriedAgain', async () => {
  SpeechLine.HELD_MS = [100];
  hold('openrouter_credits');
  line.start();
  await until('held', () => events.includes('state RETRYING credit_held'));
  sound(0, 5);
  server.refuse = null;
  const a = await connection(1);
  await until('what was said meanwhile', () => a.pieces.length === 5);
});

test('aStopDoesntWaitForCreditThatIsSetAside', async () => {
  SpeechLine.HELD_MS = [60_000];
  hold('openrouter_credits');
  line.start();
  await until('held', () => events.includes('state RETRYING credit_held'));
  sound(0, 5);
  line.drain();
  await until('the end', () => events.includes('drained false'));
});

test('aKeysSpendingLimitIsNotTriedAgain', async () => {
  hold('openrouter_key_limit');
  line.start();
  await until('refused', () => events.includes('state REFUSED key_limit'));
});

test('theLastWordsAreWaitedFor', async () => {
  line.start();
  const a = await connection(1);
  sound(0, 5);
  line.audio(Buffer.alloc(100), 100);
  line.drain();
  await until('the end is asked for after the sound', () => a.texts.length === 2 && a.pieces.length === 6);
  assert.equal(a.texts[1], '');
  a.say('{"tokens":[' + token('Bis morgen.', true, 0, 500) + ']}');
  a.say('{"tokens":[],"finished":true}');
  await until('drained', () => events.includes('drained true'));
  assert.ok(events.some((e) => e.startsWith('line Bis morgen.')));
  // After a pause: a new connection with only what comes then, and no "it's back".
  line.resume();
  const b = await connection(2);
  sound(100, 3);
  await until('only new sound', () => b.pieces.length === 3);
  assert.deepEqual(b.pieces, range(100, 103));
  assert.ok(!events.join().includes('back'), events.join());
});

test('hangingUpWhileItIsAwayStillWritesDownWhatWasSaid', async () => {
  line.start();
  const a = await connection(1);
  sound(0, 5);
  await until('sent', () => a.pieces.length === 5);
  server.refuse = 'HTTP/1.1 503 Down\r\nContent-Length: 0\r\n\r\n';
  a.socket.terminate();
  await until('broken', () => events.includes('state RETRYING offline'));
  sound(5, 5);
  line.drain();
  await sleep(200);
  assert.ok(!events.join().includes('drained'));
  server.refuse = null;
  const b = await connection(2);
  await until('all of it, then the end', () => b.pieces.join() === range(0, 10).join() && b.texts.length === 2);
  b.say('{"tokens":[],"finished":true}');
  await until('drained', () => events.includes('drained true'));
});

test('aDeadConnectionIsNoticed', async () => {
  SpeechLine.PING_MS = 100;
  SpeechLine.DEAD_MS = 600;
  line.start();
  const a = await connection(1);
  await sleep(1500);
  assert.equal(server.connections.length, 1, "quiet isn't dead");
  server.silent = true;
  await until('a new one', () => server.connections.length === 2);
});

test('whatARefusalMeans', () => {
  assert.equal(refusal(new Error('timeout')), null);
  assert.equal(refusal(new Error('HTTP 401: no'))[0], 'key_refused');
  assert.equal(refusal(new Error('HTTP 429: {"error":{"code":"too_many_live","message":"x"}}'))[0], 'too_many_live');
  assert.equal(refusal(new Error('HTTP 429: {"error":{"code":429,"message":"x"}}'))[0], 'provider_down', "a service's own code is a number");
});

test('disconnectsWhileNobodySpeaksAndComesBackWithTheVoice', async () => {
  SpeechLine.QUIET_MS = 5000;
  line.start();
  const first = await connection(1);
  for (let i = 0; i < 10; i++) line.audio(loudness(i, true), CHUNK);
  for (let i = 10; i < 80; i++) line.audio(loudness(i, false), CHUNK);
  await until('closed', () => line.state() === 'CLOSED');
  for (let i = 80; i < 100; i++) line.audio(loudness(i, false), CHUNK);
  await sleep(300);
  assert.equal(server.connections.length, 1, "quiet sound doesn't connect");
  line.audio(loudness(100, true), CHUNK);
  const second = await connection(2);
  await until('the sound before the voice too', () => second.pieces.includes(100));
  assert.equal(second.pieces[0], 81);
  assert.equal(second.pieces.length, 20, 'nothing twice, nothing missing');
  assert.ok(!events.some((e) => e.includes('RETRYING') || e.includes('REFUSED')), 'no trouble is told: ' + events);
  assert.ok(events.includes('back true'));
  assert.ok(first.pieces.includes(79));
});

test('endedWhileResting', async () => {
  SpeechLine.QUIET_MS = 2000;
  line.start();
  connection(1);
  for (let i = 0; i < 60; i++) line.audio(loudness(i, false), CHUNK);
  await until('closed', () => line.state() === 'CLOSED');
  line.drain();
  await until('drained', () => events.includes('drained true'));
  assert.equal(server.connections.length, 1);
});

// MAI only finishes its words at its end: it is ended, and a new connection goes on with what was said meanwhile.
test('finishingByAnotherConnectionLosesNothing', async () => {
  mai = true;
  line.start();
  const a = await connection(1);
  sound(0, 20);
  await until('sent', () => a.pieces.length === 20);
  a.say('{"type":"transcript-partial","text":"Send this"}');
  line.finish();
  await until('asked', () => a.texts.length === 2);
  line.finish();
  sound(20, 5);
  assert.equal(line.state(), 'OPEN');
  a.say('{"type":"transcript-final","text":"Send this."}');
  a.say('{"type":"finish"}');
  await until('its words', () => events.some((e) => e.startsWith('line Send this. ')) && events.includes('nothing'));
  const b = await connection(2);
  sound(25, 5);
  await until('the sound since then', () => b.pieces.length === 10);
  assert.deepEqual(b.pieces, range(20, 30));
  assert.equal(a.texts.length, 2, 'the first asked for the end once');
  assert.deepEqual(a.pieces, range(0, 20));
  assert.ok(!(events.includes('back true') || events.includes('back false') || events.join().includes('RETRYING')), events.join());
  line.drain();
  await until('the end', () => b.texts.length === 2);
  b.say('{"type":"finish"}');
  await until('drained', () => events.includes('drained true'));
});

test('aBreakWhileFinishingIsHeardAgain', async () => {
  mai = true;
  line.start();
  const a = await connection(1);
  sound(0, 20);
  a.say('{"type":"transcript-partial","text":"Send this"}');
  await until('sent', () => a.pieces.length === 20 && events.includes('partial Send this'));
  line.finish();
  await until('asked', () => a.texts.length === 2);
  a.socket.terminate();
  const b = await connection(2);
  await until('all of it again', () => b.pieces.join() === range(0, 20).join());
  assert.ok(events.includes('state RETRYING offline'), events.join());
});

test('stoppingWhileFinishingEnds', async () => {
  mai = true;
  line.start();
  const a = await connection(1);
  sound(0, 10);
  line.finish();
  await until('asked', () => a.texts.length === 2);
  line.drain();
  a.say('{"type":"finish"}');
  await until('drained', () => events.includes('drained true'));
  await sleep(100);
  assert.equal(server.connections.length, 1);
});

// Inworld's sound comes as text here; its pieces are counted by their number, too.
const number = (text) => Buffer.from(JSON.parse(text).audioChunk.content, 'base64').readUInt16LE(0);

test('anotherServiceTakesOverAndHearsWhatWasSaidMeanwhile', async () => {
  mai = true;
  instead = (code, detail, final) => {
    assert.deepEqual([code, final], ['vercel_no_credit', true]);
    server.refuse = null;
    mai = false;
    inworld = true;
    return true;
  };
  const body = '{"error":{"message":"x","type":"insufficient"}}';
  server.refuse = 'HTTP/1.1 402 Payment Required\r\nContent-Length: ' + body.length + '\r\n\r\n' + body;
  sound(0, 5);
  line.start();
  const a = await connection(1);
  await until('all of it', () => a.texts.length === 6);
  assert.deepEqual(a.texts.slice(1).map(number), [0, 1, 2, 3, 4]);
  assert.ok(!events.some((e) => e.startsWith('state REFUSED')));
});

test('refusedInTheMiddleTheNextServiceHearsTheOpenWordsAgain', async () => {
  instead = () => (inworld = true);
  line.start();
  const a = await connection(1);
  sound(0, 10);
  await until('sent', () => a.pieces.length === 10);
  a.say('{"tokens":[' + token('Hello.', true, 0, 480) + ',{"text":"<end>","is_final":true}]}');
  a.say('{"tokens":[' + token('And', false, 600, 800) + ']}');
  a.say('{"error_code":402,"error_type":"x","error_message":"no credit"}');
  await until('it says so', () => events.filter((e) => e === 'state CONNECTING').length === 2);
  const b = await connection(2);
  await until('again from the end of the line', () => b.texts.length === 7);
  assert.equal(number(b.texts[1]), 4);
  line.drain();
  await until('asked to finish', () => b.texts.at(-1) === '{"closeStream":{}}');
  b.say('{"result":{"transcription":{"transcript":"And bye.","isFinal":true}}}');
  b.say('{"result":{"usage":{"transcribedAudioMs":600}}}');
  await until('the end', () => events.includes('drained true'));
  assert.ok(events.some((e) => e.startsWith('line And bye.')));
});

// Inworld says nothing when it's asked to finish and nobody has talked since the last line: a message would wait for that.
test('askedToFinishWhatIsFinishedItSaysSoItself', async () => {
  inworld = true;
  line.start();
  const a = await connection(1);
  a.say('{"result":{"speechStarted":{"startTimeMs":0}}}');
  for (let n = 0; n < 10; n++) line.audio(loudness(n, true));
  await until('sent', () => a.texts.length === 11);
  line.finish();
  await until('asked', () => a.texts.at(-1) === '{"endTurn":{}}');
  a.say('{"result":{"transcription":{"transcript":"Hello.","isFinal":true,"wordTimestamps":[{"word":"Hello.","startTimeMs":100,"endTimeMs":900}]}}}');
  await until('the line', () => events.includes('line Hello.  100-900'));
  for (let n = 10; n < 25; n++) line.audio(loudness(n, false));
  await until('it got there', () => a.pings.at(-1) === 2500);
  await sleep(1000);
  assert.ok(!events.includes('nothing'));
  line.finish();
  assert.ok(events.includes('nothing'));
  assert.ok(line.length() - line.written() <= 700);
});

// Right after a new connection it hasn't heard the kept sound yet, so nobody talking says nothing.
test('whatInworldHasNotHeardYetIsNotFinished', async () => {
  inworld = true;
  for (let n = 0; n < 30; n++) line.audio(loudness(n, true));
  for (let n = 30; n < 40; n++) line.audio(loudness(n, false));
  line.start();
  const a = await connection(1);
  await until('open', () => events.includes('state OPEN'));
  line.finish();
  assert.ok(!events.includes('nothing'));
  assert.equal(line.written(), 0);
  await until('asked behind all of it', () => a.texts.at(-1) === '{"endTurn":{}}');
  assert.equal(a.texts.length, 42);
  a.socket.terminate();
  const b = await connection(2);
  await until('all of it again', () => b.texts.length === 41);
  assert.equal(number(b.texts[1]) & 0xff, number(a.texts[1]) & 0xff);
});

test('theQuietThatKeepsInworldOpenDoesntCount', async () => {
  inworld = true;
  SpeechLine.IDLE_MS = 50;
  line.start();
  const a = await connection(1);
  sound(0, 10);
  await until('quiet of its own', () => a.texts.length > 14);
  SpeechLine.IDLE_MS = 60_000;
  await sleep(200);
  const quiet = (a.texts.length - 11) * 100;
  a.say(`{"result":{"transcription":{"transcript":"Hello.","isFinal":true,"wordTimestamps":[{"word":"Hello.","startTimeMs":${quiet + 100},"endTimeMs":${quiet + 900}}]}}}`);
  await until('the line', () => events.includes('line Hello.  100-900'));
  assert.equal(line.written(), 900);
});

test('vercelsCreditIsUsedUp', async () => {
  mai = true;
  const body = '{"error":{"message":"x","type":"insufficient"}}';
  server.refuse = 'HTTP/1.1 402 Payment Required\r\nContent-Length: ' + body.length + '\r\n\r\n' + body;
  line.start();
  await until('refused, not tried again', () => events.includes('state REFUSED vercel_no_credit'));
  sound(0, 5);
  line.drain();
  await until('left for the recording', () => events.includes('drained false'));
});

test('aSecondBreakBeforeAnyWordLosesNothing', async () => {
  line.start();
  const a = await connection(1);
  sound(0, 100);
  await until('sent', () => a.pieces.length === 100);
  a.say('{"tokens":[' + token('Guten Tag.', true, 100, 1900) + ',{"text":"<end>","is_final":true}]}');
  a.say('{"tokens":[' + token('Ich rede und rede', false, 2200, 9900) + ']}');
  await until('the unfinished words', () => events.includes('partial Ich rede und rede'));
  a.socket.terminate();
  const b = await connection(2);
  await until('again', () => b.pieces.length === 81);
  b.socket.terminate();
  const c = await connection(3);
  await until('something', () => c.pieces.length > 5);
  assert.ok(c.pieces[0] <= 19, 'begins at ' + c.pieces[0]);
});

test('keptSoundIsPingedInBetweenSoASlowConnectionDoesntLookDead', async () => {
  sound(0, 300);
  line.start();
  const a = await connection(1);
  await until('all of it', () => a.pieces.length === 300);
  await until('pinged each second of it', () => range(1, 30).every((s) => a.pings.includes(s * 1000)));
});

// A line without times says nothing about sound that is still on its way to the service.
for (const [name, say] of [
  ['scribe', (a) => a.say('{"message_type":"committed_transcript_with_timestamps","text":"Guten Tag."}')],
  ['mai', (a) => (a.say('{"type":"transcript-delta","delta":"Guten Tag."}'), a.say('{"type":"transcript-partial","text":""}'), a.say('{"type":"transcript-partial","text":""}'))],
])
  test('aLateLineOnAStalledConnectionLosesNothing ' + name, async () => {
    [mai, scribe] = [name === 'mai', name === 'scribe'];
    SpeechLine.PING_MS = 100;
    line.start();
    await until('connected', () => events.includes('state OPEN'));
    const a = server.connections[0];
    for (let i = 0; i < 20; i++) {
      sound(i, 1);
      await sleep(20);
    }
    await sleep(300);
    server.silent = true;
    sound(20, 40);
    await sleep(400);
    say(a);
    await until('the late line', () => events.some((e) => e.startsWith('line Guten Tag.')));
    assert.ok(line.written() <= 1300, 'not written: what never got there, nor what came last, but ' + line.written());
    server.silent = false;
    a.socket.terminate();
    await until('a new one', () => server.connections.length === 2 && line.state() === 'OPEN');
    const b = server.connections[1];
    const got = () => (scribe ? b.texts.filter((t) => t.includes('audio_base_64')).map((t) => Buffer.from(JSON.parse(t).audio_base_64, 'base64').readUInt16LE(0)) : b.pieces);
    await until('all of it', () => got().at(-1) === 59);
    assert.ok(got()[0] <= 13, 'begins with ' + got()[0]);
  });

test('whatWasSpokenIntoADeadConnectionIsHeardAgain', async () => {
  SpeechLine.PING_MS = 100;
  SpeechLine.DEAD_MS = 600;
  line.start();
  const a = await connection(1);
  sound(0, 20);
  await until('sent', () => a.pieces.length === 20);
  a.say('{"tokens":[' + token('Guten Tag.', true, 100, 1900) + ',{"text":"<end>","is_final":true}]}');
  await until('line', () => events.some((e) => e.startsWith('line Guten Tag.')));
  a.dead = true; // The network is gone, nobody says so.
  sound(20, 80);
  await until('noticed', () => server.connections.length > 1);
  const heard = () => server.connections.at(-1).pieces;
  await until('sent again', () => heard().at(-1) === 99);
  assert.ok(heard()[0] <= 20, 'begins at ' + heard()[0]);
});

test('withoutAnySoundTheConnectionRestsAndOpenWordsAreAskedFor', async () => {
  Object.assign(SpeechLine, { QUIET_MS: 1500, IDLE_MS: 300 });
  line.start();
  const a = await connection(1);
  sound(0, 3);
  await until('sent', () => a.pieces.length === 3);
  a.say('{"tokens":[' + token('Ich', false, 100, 200) + ']}');
  await until('asked for the open words', () => a.texts.some((t) => t.includes('finalize')));
  a.say('{"tokens":[' + token('Ich.', true, 100, 200) + ',{"text":"<fin>","is_final":true}]}');
  await until('rests', () => line.state() !== 'OPEN'); // The microphone gives nothing.
  assert.equal(server.connections.length, 1);
});

/** Away from the start for longer than sound is kept: what was said in the beginning is told. */
test('neverConnectedForLongIsToldToo', async () => {
  server.refuse = 'HTTP/1.1 503 Down\r\nContent-Length: 0\r\n\r\n';
  line.start();
  for (let i = 0; i < 1000; i++) line.audio(loudness(i, true), CHUNK);
  server.refuse = null;
  await connection(1);
  await until('told', () => events.includes('lost 0-10000'));
});
