'use strict';
// Port of SpeechLine.java. The connection to a live speech service, for as long as a recording runs.
// Sound goes in without a gap; when the connection breaks, it is kept and sent once there's a new one,
// from the end of the last finished line on, so nothing said is lost and nothing comes twice. Times
// are ms of the sound given to audio().
//
// service, what to connect to, asked for each connection:
//   speech()                  a LiveSpeech
//   url(), headers()          may throw
//   fresh()                   optional: it is tried from the start again
//   instead(code, detail, final, tries)   optional: a connection failed; true: speech() gives another service from now on
//   used(service, dollars)    optional: what the connection has cost since it was last told, at list price
//
// events, told in order:
//   partial(text, lang, voice, tr), line(line), moreTranslation(text, voice), nothing()   as LiveSpeech tells them
//   state(state, code, detail)   code and detail say why (LiveSpeech's problem, "offline" without a connection)
//   late(code, detail)          words take longer than they should, the connection may be gone: state() is RETRYING until state("OPEN") is told. What is being recognised stays
//   back(again)                  it's back, or connected anew (renew); again: the words left unfinished are heard again
//   lost(fromMs, toMs)           this stretch of the sound got to no connection and won't: it isn't written down
//   credits(left, low)
//   drained(complete)            after drain(): everything said is in, or couldn't be got (complete false)
//   log(line)
//
// States: "CONNECTING"; "OPEN"; "RETRYING", broken and tried again by itself; "REFUSED", it doesn't try
// again until resume(); "CLOSED".
//
// opener(url, headers, { message(text), ended(code, why) }, timeoutMs) → Promise of a socket
// (websocket.js's openSocket).

const { openSocket } = require('./websocket');
const { again, BYTES_PER_MS } = require('./live-speech');
const { Vad } = require('./vad');

const CHUNK_MS = 100,
  CHUNK = CHUNK_MS * BYTES_PER_MS;
/** Sound kept: a minute without a connection, and what was unfinished before. */
const KEEP_CHUNKS = 900;
const BEFORE_MS = 30_000;
/** After this much sound a ping, also when kept sound goes out at once: else a slow connection looks dead until all of it is through. */
const PING_SOUND_MS = 1000;
/** The service says that someone talks at most this long after they begin. */
const HEARD_MS = 700;
/** A soft sound counts as a voice once somebody may have been speaking for this long without a gap (ms). */
const MAY_MS = 100;
/** Sent along from before the voice that opens a resting connection again. */
const LEAD_MS = 2000;
/**
 * OpenRouter sets $0.50 aside for each live connection, and all of them must fit in half the
 * balance: it refuses with 402 below about $1, or while others are open or just closed.
 */
const HELD = 'credit_held';
/** More than this waiting in the socket: the rest is kept back, so a break costs no more than that. */
const FULL_BYTES = 32_000;

/** Is this worth trying again by itself? */
const worth = (code) => !['key_refused', 'key_limit', 'service_no_credit', 'no_key', 'certificate'].includes(code) && !code.startsWith('vercel_') && again(code);

const words = (ex) => String((ex && ex.message) || ex);

class Connection {
  constructor(line, number, speech) {
    Object.assign(this, { line, number, speech });
    this.socket = null;
    /** The sound it was sent begins here; sent so far; and at the last ping. */
    this.from = this.at = this.pinged = 0;
    this.ending = false;
    /** It ends so that the service finishes its words; a new connection goes on right behind it. */
    this.turning = this.turn = false;
    this.endedAt = 0;
    this.lastSent = this.lastPing = Date.now();
    this.asks = [];
    /** Sound of its own making (keepAlive), which its times count too, ms. */
    this.quiet = 0;
    /** For its cost: when it opened (0 not yet), how much sound went out, what was told already, and that it ended. */
    this.openedAt = this.countedAt = 0;
    this.sound = 0;
    this.told = 0;
    this.counted = false;
  }

  opened() {
    this.openedAt = this.countedAt = Date.now();
  }

  /** Tells what it cost: now and then while it's open, so little is missing if the app is killed, and at its end once. */
  count(end) {
    const t = Date.now();
    if (!this.openedAt || this.counted || (!end && t - this.countedAt < SpeechLine.COUNT_MS)) return;
    this.counted = end;
    this.countedAt = t;
    const all = this.speech.price(this.sound, t - this.openedAt);
    const more = Math.round((all - this.told) * 1e8) / 1e8;
    this.told = all;
    if (more <= 0 || !this.line.service.used) return;
    try {
      this.line.service.used(this.speech.service(), more);
    } catch (ex) {
      this.line.events.log("speech: a cost couldn't be counted: " + words(ex)); // Counting never stops the line.
    }
  }

  /** The service is told how much of its sound surely got there. */
  arrived() {
    this.speech.arrived(this.socket.ponged() - this.from);
  }

  /** Closed by the app. */
  close() {
    clearInterval(this.timer);
    if (this.socket) this.socket.close();
    this.count(true);
  }
}

class SpeechLine {
  constructor(service, events, opener = (url, headers, listener, ms) => openSocket(url, headers, listener, ms, 'live speech')) {
    Object.assign(this, { service, events, opener });
    this.kept = [];
    this.keptFrom = 0;
    this.chunk = Buffer.alloc(CHUNK);
    this.filled = 0;
    /** Somebody may speak in the chunk being filled, and in each kept one. */
    this.speaks = false;
    this.voices = [];
    /** The service is to be asked for something else (renew): what it was asked for last, and is to be. */
    this.wanted = this.asked = 0;
    this.creditHeld = false;
    this.now = null;
    this.is = 'CLOSED';
    this.numbers = this.tries = 0;
    this.retry = null;
    /** Every word up to here is in finished lines, or was told as lost. */
    this.done = 0;
    /** Words are open that aren't in a line. */
    this.unfinished = false;
    this.draining = this.closed = this.wasOpen = false;
    /** Words are late (events.late). */
    this.late = false;
    /** The last connection's service said how far it had heard: done is exact. */
    this.exact = false;
    /** Closed because nobody speaks; not an error. */
    this.resting = false;
    /** Between two connections of its own making (finish), not a break. */
    this.turned = false;
    this.vad = new Vad();
    this.voiced = 0;
    /** For so many ms in a row somebody may have spoken. */
    this.mayMs = 0;
    this.lastVoice = 0;
    /** The pieces of the sound with a voice in them, by number, behind done. */
    this.spoke = [];
    /** When sound came last: none does while the microphone fails. nudged: open words were asked for since then. */
    this.lastAudio = Date.now();
    this.nudged = false;
    /** How far a connection got before it broke, -1 while none is broken. */
    this.brokenAt = -1;
    this.timer = setInterval(() => this.watch(), 500);
    if (this.timer.unref) this.timer.unref();
  }

  state() {
    return this.turned ? 'OPEN' : this.late ? 'RETRYING' : this.is;
  }

  /** ms of sound with a voice in it that no connection got: what ending at once would lose. */
  unsent() {
    const got = Math.max(this.done, this.now ? this.now.at : this.brokenAt);
    return this.closed || this.resting || this.lastVoice <= got ? 0 : this.end() - got;
  }

  /** Every word up to here is in finished lines. */
  written() {
    return this.resting ? this.end() : this.done;
  }

  /** All the sound so far, ms. */
  length() {
    return this.end() + Math.trunc(this.filled / BYTES_PER_MS);
  }

  /**
   * The service is asked for something else from now on (service.speech): a new connection, which
   * hears again what isn't in a finished line, so no word is lost.
   */
  renew() {
    if (this.closed || this.draining) return;
    this.wanted++;
    if (this.now && this.leave(this.now)) this.connect(); // Otherwise the next connection asks for it.
  }

  end() {
    return this.keptFrom + this.kept.length * CHUNK_MS;
  }

  /** 16 kHz mono 16-bit sound (a Buffer), any length. speaks: somebody may in it (VoiceNet.perhaps). */
  audio(pcm, length = pcm.length, speaks = false) {
    if (this.closed || this.draining) return;
    for (let i = 0; i < length; ) {
      const n = Math.min(length - i, CHUNK - this.filled);
      this.speaks ||= speaks;
      pcm.copy(this.chunk, this.filled, i, i + n);
      this.filled += n;
      i += n;
      if (this.filled === CHUNK) this.keep();
    }
    this.vad.add(pcm, length, (voice) => (this.voiced = voice ? this.voiced + 1 : 0));
    this.mayMs = speaks ? this.mayMs + length / BYTES_PER_MS : 0;
    const voice = this.voiced >= 3 || this.mayMs >= MAY_MS; // A soft one isn't loud, but may be known as one.
    if (voice) {
      this.lastVoice = this.end();
      const piece = Math.trunc(this.lastVoice / CHUNK_MS);
      if (this.spoke.at(-1) !== piece) this.spoke.push(piece);
    }
    this.lastAudio = Date.now();
    this.nudged = false;
    if (this.resting && voice) {
      this.resting = false;
      this.done = Math.max(this.done, this.end() - LEAD_MS);
      this.events.log('speech: a voice again, connecting');
      this.connect();
    } else this.pump();
  }

  keep() {
    this.chunk.fill(0, this.filled);
    this.filled = 0;
    this.kept.push(this.chunk);
    this.voices.push(this.speaks);
    this.speaks = false;
    this.chunk = Buffer.alloc(CHUNK);
    while (this.kept.length > KEEP_CHUNKS) {
      this.kept.shift();
      this.voices.shift();
      this.keptFrom += CHUNK_MS;
    }
  }

  start() {
    if (this.closed || this.now || this.is === 'CONNECTING') return;
    this.draining = false;
    this.fresh();
    this.connect();
  }

  /** Goes on after drain() or a refusal: a new connection, with what wasn't written down yet. */
  resume() {
    if (this.closed) return;
    this.draining = this.resting = this.turned = false;
    this.lastVoice = this.end();
    clearTimeout(this.retry);
    const old = this.now;
    this.now = null;
    this.is = 'CLOSED';
    if (old) old.close();
    this.start();
  }

  /** There's a network again, or another one: tried at once. */
  networkChanged() {
    if (this.closed) return;
    if (this.now) {
      this.now.lastPing = 0; // Asked at once whether it still works.
      this.pump();
      return;
    }
    if (this.is !== 'RETRYING') return;
    clearTimeout(this.retry);
    this.fresh();
    this.connect();
  }

  fresh() {
    this.tries = 0;
    if (this.service.fresh) this.service.fresh();
  }

  instead(code, detail, final) {
    if (!this.service.instead || !this.service.instead(code, detail, final, this.tries)) return false;
    this.events.log('speech: ' + code + ': another service takes over');
    return true;
  }

  /** Has the service finish the words it has heard. */
  finish() {
    const c = this.now;
    if (!c || c.ending) return;
    c.arrived();
    const heard = c.from + c.speech.upTo(HEARD_MS);
    if (!c.speech.open() && heard >= this.lastVoice) {
      this.done = Math.max(this.done, Math.min(heard, this.end()));
      this.events.nothing();
      return;
    }
    const ask = c.speech.finish();
    if (ask === null) c.turn = true;
    else c.asks.push(ask);
    this.pump();
  }

  /** Has the service write down what it has heard so far, without waiting for a pause. */
  hurry() {
    this.ask(this.now && this.now.speech.hurry());
  }

  /** What comes from now on is a line of its own. */
  apart() {
    this.ask(this.now && this.now.speech.apart());
  }

  ask(what) {
    if (!what || this.now.ending) return;
    this.now.asks.push(what);
    this.pump();
  }

  /** ms of sound behind the last words of which it is known that nothing was said in it; -1: nobody knows. */
  quietBehind() {
    if (this.now) return this.now.speech.quietBehind();
    return !this.exact ? -1 : this.lastVoice > this.done ? 0 : this.end() - this.done;
  }

  /** Up to where the words have come, in lines or not, ms; -1: nobody knows. */
  heardTo() {
    const to = this.now ? this.now.speech.heardTo() : -1;
    return to < 0 ? -1 : this.now.from + to;
  }

  /** How long the words may take that finish() asks for, 0: they come at once. */
  wordsTakeMs() {
    return this.now ? this.now.speech.wordsTakeMs() : 0;
  }

  /**
   * No more sound: what's there is still sent, also when the connection has to come back first, the
   * last words are waited for, then it closes and drained() is told.
   */
  drain() {
    if (this.closed || this.draining) return;
    if (this.filled > 0) this.keep();
    this.draining = true;
    if (this.resting) this.done = this.end();
    if (!this.now && this.is === 'RETRYING' && this.creditHeld) {
      clearTimeout(this.retry);
      this.is = 'REFUSED';
    }
    if (!this.now && (this.is === 'REFUSED' || this.is === 'CLOSED')) this.events.drained(this.end() <= this.done);
    else this.pump();
  }

  /** The end, whatever is still on its way. */
  close() {
    this.closed = true;
    this.turned = false;
    const c = this.now;
    this.now = null;
    this.is = 'CLOSED';
    clearInterval(this.timer);
    clearTimeout(this.retry);
    if (c) c.close();
  }

  // ------------------------------------------------------------------ connecting

  /** said: also when it isn't the first connection. */
  connect(said = false) {
    if (this.closed || this.now || this.is === 'CONNECTING') return;
    this.is = 'CONNECTING';
    if (said || (this.tries === 0 && !this.wasOpen)) this.events.state('CONNECTING', '', '');
    this.open();
  }

  async open() {
    this.asked = this.wanted;
    const c = new Connection(this, ++this.numbers, this.service.speech());
    let socket;
    try {
      socket = await this.opener(
        this.service.url(),
        this.service.headers(),
        { message: (text) => this.heard(c, text), ended: (code, why) => this.lost(c, code + (why ? ' ' + why : '')) },
        10_000,
      );
      c.socket = socket;
      c.opened();
      this.nudged = false; // It hears the open words again, so they are asked for again.
      const hello = c.speech.hello();
      if (hello !== null) socket.send(hello);
    } catch (ex) {
      c.close();
      if (c.number === this.numbers) this.failed(ex, c.speech);
      return;
    }
    if (this.closed || this.is !== 'CONNECTING' || c.number !== this.numbers) {
      c.close();
      return;
    }
    let lostFrom = 0,
      lostTo = 0;
    const end = this.end();
    let from = this.done;
    if (this.brokenAt >= 0 && !this.exact) from = Math.max(from, Math.min(this.brokenAt, end) - BEFORE_MS);
    const heardAgain = !this.unfinished || Math.max(from, this.keptFrom) <= this.done + CHUNK_MS;
    from = Math.trunc(Math.min(end, Math.max(from, this.keptFrom)) / CHUNK_MS) * CHUNK_MS;
    c.from = c.at = c.pinged = Math.max(this.keptFrom, from);
    this.spoke = this.spoke.filter((n) => n >= Math.trunc(this.done / CHUNK_MS));
    if (c.from > this.done) {
      // It isn't sent again: what was said in it is written down from the recording. Whether it was words nobody can tell yet, only that someone spoke.
      const voice = this.spoke.length ? this.spoke[0] * CHUNK_MS : -1, said = this.unfinished || (voice >= 0 && voice <= c.from);
      if (said || this.keptFrom > Math.max(this.done, this.brokenAt)) {
        lostFrom = this.unfinished ? this.done : Math.max(this.done, said ? voice - 1000 : this.brokenAt);
        lostTo = c.from;
      }
    }
    const quietly = this.turned,
      back = this.wasOpen && !quietly;
    this.turned = this.unfinished = false;
    this.wasOpen = true;
    this.brokenAt = -1;
    this.exact = c.speech.heardTo() >= 0;
    this.now = c;
    this.is = 'OPEN';
    const renew = this.asked !== this.wanted;
    if (end > c.at + CHUNK_MS) this.events.log('speech: sending ' + (end - c.at) / 1000 + ' s of kept sound');
    if (lostTo > lostFrom) {
      this.events.lost(lostFrom, lostTo);
      this.done = Math.max(this.done, lostTo); // Whoever was told of it sees to it.
    }
    if (back) this.events.back(heardAgain);
    if (!quietly) this.events.state('OPEN', '', '');
    if (!socket.open()) {
      this.lost(c, 'closed at once'); // It ended before it was taken up.
      return;
    }
    if (renew && this.leave(c)) {
      this.connect();
      return;
    }
    // Quiet that keeps it open, pings, and what a full socket kept back.
    c.timer = setInterval(() => this.pump(), 100);
    if (c.timer.unref) c.timer.unref();
    this.pump();
  }

  failed(ex, speech) {
    const message = words(ex);
    let no = refusal(ex);
    const status = /^HTTP (\d{3})/.exec(message);
    const own = status ? speech.refused(Number(status[1]), message) : null;
    if (own !== null) no = [own, message];
    if (no && !worth(no[0])) this.refuse(no[0], no[1]);
    else this.tryAgain(no ? no[0] : 'offline', no ? no[1] : message);
  }

  /** steady: the connection had held for a while. */
  tryAgain(code, detail, steady = false) {
    if (this.closed) return;
    this.turned = false;
    this.creditHeld = code === HELD;
    if (this.creditHeld && this.draining) {
      this.refuse(code, detail); // The rest is written down from the recording: nobody waits for this.
      return;
    }
    this.tries++;
    const other = this.instead(code, detail, false);
    if (other) this.creditHeld = false;
    const waits = this.creditHeld ? SpeechLine.HELD_MS : SpeechLine.RETRY_MS;
    const wait = steady && this.tries === 1 && !this.creditHeld ? 0 : waits[Math.min(this.tries, waits.length) - 1];
    this.is = 'RETRYING';
    this.retry = setTimeout(() => this.connect(), wait);
    this.events.log('speech: ' + code + ': ' + detail + '; again in ' + wait / 1000 + ' s');
    this.events.state('RETRYING', code, detail);
  }

  refuse(code, detail) {
    if (this.closed) return;
    const waiting = this.draining;
    this.events.log('speech: refused: ' + code + ': ' + detail);
    this.turned = false;
    if (this.instead(code, detail, true)) {
      this.tries = 0;
      this.is = 'CLOSED';
      this.connect(true);
      return;
    }
    this.is = 'REFUSED';
    this.events.state('REFUSED', code, detail);
    if (waiting) this.events.drained(false);
  }

  // ------------------------------------------------------------------ sending

  /** The kept sound, then what comes, and what is asked, in order: all that can go out now. */
  pump() {
    const c = this.now;
    if (!c || !c.socket || c.pumping) return;
    c.pumping = true;
    try {
      while (c === this.now && this.step(c));
    } catch (ex) {
      this.lost(c, words(ex));
    } finally {
      c.pumping = false;
    }
  }

  /** Sends the next thing; false when there is nothing to send now. */
  step(c) {
    if (c.socket.buffered && c.socket.buffered() > FULL_BYTES) return false;
    let i = (c.at - this.keptFrom) / CHUNK_MS;
    if (i < 0) {
      // Slower than people talk, for over a minute: said as lost by whoever counts.
      const from = c.at;
      this.events.log('speech: ' + -i * CHUNK_MS + ' ms of sound dropped, the connection is too slow');
      c.from += this.keptFrom - c.at; // Times go on counting from what is really sent.
      c.at = this.keptFrom;
      i = 0;
      this.events.lost(from, this.keptFrom);
      if (c !== this.now) return false;
    }
    const t = Date.now();
    let what;
    if (t - c.lastPing > SpeechLine.PING_MS || c.at - c.pinged >= PING_SOUND_MS) {
      c.lastPing = t;
      c.pinged = c.at;
      c.socket.ping(c.at); // Its answer says that the sound up to here arrived.
      return true;
    }
    c.arrived();
    if (i < this.kept.length && !c.turning) {
      what = c.speech.audio(this.kept[i], this.voices[i]);
      c.at += CHUNK_MS;
      c.sound += CHUNK_MS;
      c.lastSent = t;
    } else if (c.asks.length) what = c.asks.shift();
    else if ((c.turn || this.draining) && !c.ending) {
      c.ending = true;
      c.turning = !this.draining;
      c.endedAt = t;
      what = c.speech.end();
      const more = c.turning ? null : c.speech.endAgain();
      if (more !== null) c.asks.push(more);
    } else if (t - c.lastSent > SpeechLine.IDLE_MS && !c.ending && (what = c.speech.keepAlive()) !== null) {
      c.lastSent = t;
      if (Buffer.isBuffer(what)) c.sound += Math.trunc(what.length / BYTES_PER_MS);
      c.quiet += c.speech.quietMs();
    } else return false;
    c.socket.send(what);
    return true;
  }

  watch() {
    const c = this.now;
    if (!c || !c.socket) return;
    const t = Date.now();
    c.count(false);
    if (c.ending && t - c.endedAt > Math.max(SpeechLine.LAST_WORDS_MS, c.speech.wordsTakeMs())) {
      if (c.turning) this.lost(c, "the last words didn't come");
      else this.finishedWith(c, false);
    } else if (t - Math.max(c.socket.lastFrameAt(), c.lastSent > t - 1000 && c.at < this.end() ? t : 0) > SpeechLine.DEAD_MS) this.lost(c, 'nothing came back for ' + SpeechLine.DEAD_MS / 1000 + ' s');
    else {
      if ((this.unfinished || this.unheard(c)) && !this.nudged && !this.draining && t - this.lastAudio > SpeechLine.IDLE_MS) {
        this.nudged = true;
        this.finish(); // No sound comes any more: the service would wait for the pause behind the last words.
      }
      this.rest(c);
    }
  }

  /** Sound is there that this service hasn't written down yet, and it says so. */
  unheard(c) {
    const to = c.speech.heardTo();
    return to >= 0 && c.from + to < c.at - 5 * CHUNK_MS;
  }

  rest(c) {
    if (this.draining || this.unfinished || this.unheard(c) || (this.end() - this.lastVoice < SpeechLine.QUIET_MS && Date.now() - this.lastAudio < SpeechLine.QUIET_MS) || c.at < this.end() - 5 * CHUNK_MS) return;
    this.now = null;
    this.is = 'CLOSED';
    this.resting = true;
    this.done = Math.max(this.done, c.at);
    this.events.log('speech: nobody spoke for ' + SpeechLine.QUIET_MS / 1000 + ' s, disconnected until someone does');
    c.close();
  }

  // ------------------------------------------------------------------ hearing

  current(c) {
    return c === this.now || (!this.now && this.is === 'CONNECTING' && c.number === this.numbers);
  }

  heard(c, text) {
    if (!this.current(c)) return;
    const { events } = this;
    const voice = (v) => (v ? c.number + '.' + v : '');
    if (c.socket) c.arrived();
    const late = this.late;
    this.late = false;
    c.speech.message(text, {
      late: (detail) => {
        this.late = true;
        if (late) return;
        events.log('speech: ' + detail);
        events.late('offline', detail);
      },
      partial: (t, lang, v, tr) => {
        this.unfinished = t !== '';
        if (this.unfinished) this.tries = 0;
        events.partial(t, lang, voice(v), tr);
      },
      line: (l) => {
        this.tries = 0;
        const at = (ms) => (ms < 0 ? -1 : c.from + Math.max(0, ms - c.quiet));
        if (l.endMs >= 0) this.done = Math.max(this.done, at(l.endMs));
        events.line({ ...l, voice: voice(l.voice), startMs: at(l.startMs), endMs: at(l.endMs) });
      },
      moreTranslation: (t, v) => events.moreTranslation(t, voice(v)),
      nothing: () => events.nothing(),
      done: (ms) => (this.done = Math.max(this.done, c.from + ms)),
      problem: (code, detail, more) => {
        if (code === 'not_understood') events.log('speech: a message not understood, ' + detail.length + ' characters'); // Not what it says: it can be what someone said.
        else if (more) this.lost(c, detail, code);
        else if (this.leave(c)) this.refuse(code, detail);
      },
      credits: (left, low) => events.credits(left, low),
    });
    if (late && !this.late && c === this.now) events.state('OPEN', '', '');
    if (c.speech.finished() && c.ending) {
      if (c.turning) this.goesOn(c);
      else this.finishedWith(c, true);
    }
  }

  /** This connection is over: taken away, once. */
  leave(c) {
    if (this.closed || c !== this.now) return false;
    this.now = null;
    this.late = false;
    this.is = 'CLOSED';
    if (this.brokenAt < 0) this.brokenAt = c.at;
    c.close();
    return true;
  }

  lost(c, why, code = 'offline') {
    if (c.ending && !c.turning && c === this.now) this.finishedWith(c, c.speech.finished()); // Without its last answer, what was still open is written down from the sound.
    else if (this.leave(c)) this.tryAgain(code, why, c.openedAt > 0 && Date.now() - c.openedAt >= SpeechLine.STEADY_MS);
  }

  /** Its words are finished: what was said since it was asked goes to a new connection. */
  goesOn(c) {
    if (this.closed || c !== this.now) return;
    this.now = null;
    this.done = Math.max(this.done, c.at);
    this.brokenAt = -1;
    this.unfinished = false;
    const over = this.draining && this.end() <= this.done;
    this.turned = !over;
    this.is = over ? 'CLOSED' : 'CONNECTING';
    if (over) this.wasOpen = false;
    c.close();
    if (over) {
      this.events.drained(true);
      return;
    }
    this.events.nothing();
    if (!this.closed && !this.now) this.open();
  }

  /** drain() is through with it. */
  finishedWith(c, complete) {
    if (c !== this.now) return;
    if (complete) this.done = c.at; // Else what isn't in a finished line is left for the recording.
    this.unfinished = false;
    if (!this.leave(c)) return;
    this.brokenAt = -1;
    this.wasOpen = false; // Going on after a pause isn't a break.
    this.events.drained(complete);
  }
}

/** What the cloud or the service said to a connection it didn't take ("HTTP 402: {json}"): [code, detail]; null: it said nothing. */
function refusal(ex) {
  const m = words(ex);
  const h = /^HTTP (\d{3})/.exec(m);
  if (!h) {
    if (ex && typeof ex.fatal === 'boolean' && ex.code) return [ex.code, m]; // The cloud's, before anything was asked.
    return m.includes('certificate') ? ['certificate', m] : null;
  }
  const status = Number(h[1]),
    json = m.indexOf('{');
  if (json >= 0)
    try {
      const e = JSON.parse(m.substring(json)).error;
      // The cloud's codes are words, a service's own are numbers.
      if (e && typeof e.code === 'string') return [e.code, e.message === undefined ? m : String(e.message)];
    } catch {
      /* Cut short. The status says enough. */
    }
  return [
    m.includes('budget is insufficient') // OpenRouter's 403 for a key that has less left than a live connection sets aside.
      ? 'key_limit'
      : status === 401 || status === 403
      ? 'key_refused'
      : status === 402
        ? m.includes('openrouter_key_limit')
          ? 'key_limit'
          : HELD
        : status === 408 || status === 429 || status >= 500
          ? 'provider_down'
          : 'provider_refused',
    m,
  ];
}

/** Without a voice for QUIET_MS the connection is closed (it's billed by the minute); the next voice opens it again. COUNT_MS: how often an open connection's cost so far is told. */
Object.assign(SpeechLine, {
  QUIET_MS: 150_000,
  /** A connection that held this long and then breaks is tried again at once; one that breaks sooner waits, or a service that keeps breaking would be asked without a pause. */
  STEADY_MS: 3000,
  RETRY_MS: [1000, 2000, 4000, 8000],
  HELD_MS: [5000, 15_000, 30_000, 60_000],
  COUNT_MS: 10_000,
  PING_MS: 250,
  DEAD_MS: 5000,
  LAST_WORDS_MS: 3000,
  IDLE_MS: 5000,
  refusal,
});

module.exports = { SpeechLine, refusal, CHUNK_MS, CHUNK, KEEP_CHUNKS, BEFORE_MS, LEAD_MS, HELD };
