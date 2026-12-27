'use strict';
// One request that knows how far it got (OpenRouter.java's exchange): a recording's upload that broke
// off or stands still before all of it was out can go again without being paid twice; one that was out
// whole can't. fetch doesn't tell, so this is Node's own http. Control is how it's stopped from outside.

const http = require('http');
const https = require('https');
const { tr, deferred } = require('./util');
const netLog = require('./net-log');

/** Lowered by tests. */
const LIMITS = {
  CONNECT_MS: 20_000,
  READ_MS: 120_000,
  /** The waits before each new try when OpenRouter couldn't be reached or the upload broke off. */
  RETRY_WAITS_MS: [2_000, 5_000, 10_000, 20_000, 30_000],
  /** How long a recording's transcription keeps trying by itself before it's kept as failed. */
  RETRY_BUDGET_MS: 90_000,
  /**
   * How soon after a small request was handed over (on a kept-alive connection) a broken connection still
   * counts as Dropped: a network that forgot the connection answers its first bytes with a reset. Later,
   * the model may be working already. Uploads have connections of their own: for them only a break while
   * writing counts.
   */
  DROP_MS: 1_000,
  /** An upload that makes no progress this long is given up and tried again. */
  STALL_MS: 25_000,
};

/** A request larger than this gets a connection of its own. */
const LARGE = 64 * 1024;
/** The upload is written in pieces of this size, each one counting as progress. */
const PIECE = 16 * 1024;

/** Stopped with Cancel. */
class Cancelled extends Error {
  constructor(cause) {
    super(tr('Stopped. The recording is kept; try it again there.'), cause ? { cause } : undefined);
    this.name = 'Cancelled';
    this.friendly = this.message;
  }
}

/** The connection broke off before the other side could have the whole request, before any answer: it didn't get or start it. */
class Dropped extends Error {
  constructor(cause) {
    super(tr('The connection to OpenRouter was lost. Check your internet connection, then retry.'), { cause });
    this.name = 'Dropped';
    this.friendly = this.message;
  }
}

/** What one call can be told from outside, and tells: Cancel, and the next try coming. */
class Control {
  constructor(budgetMs = LIMITS.RETRY_BUDGET_MS, signal = null) {
    this.budgetMs = budgetMs;
    /** How often an answer of "busy" (429, 5xx) is tried again here; 0: the caller does it. */
    this.busyTries = 2;
    /** How the last speech request sent its audio ("flac", "wav"), and why it changed ("" if not). */
    this.format = this.formatNote = '';
    this.kind = '';
    this.stopped = this.awaiting_ = false;
    this.abort = null;
    this.listener = null;
    this.end = deferred();
    /** Aborted by kill: for what only knows signals. */
    this.killed = new AbortController();
    if (signal) {
      if (signal.aborted) this.kill();
      else signal.addEventListener('abort', () => this.kill(), { once: true });
    }
  }

  onRetry(fn) {
    this.listener = fn;
    return this;
  }

  /**
   * Stop trying: a wait ends and no new try starts; an upload under way is broken off. Once the whole
   * request is out its answer is still taken: throwing it away would only make a retry pay twice.
   */
  cancel() {
    this.stopped = true;
    if (this.abort && !this.awaiting_) this.abort();
    this.end.resolve();
  }

  /** Stops the call at once, also while its answer is awaited (the note is gone). */
  kill() {
    this.stopped = true;
    if (this.abort) this.abort();
    this.killed.abort();
    this.end.resolve();
  }

  cancelled() {
    return this.stopped;
  }

  /** How to break off the request under way (null: none). */
  using(abort) {
    this.abort = abort;
    this.awaiting_ = false;
    if (this.stopped && abort) abort();
  }

  /** The request is out whole; from now on its answer is awaited. */
  awaiting() {
    this.awaiting_ = true;
  }

  /** attempt: 1 is the second try; waitMs until it, and why. */
  retrying(attempt, waitMs, why) {
    if (this.listener) this.listener(attempt, waitMs, why);
  }

  /** Waits ms, or until cancelled (then it throws). wait(ms): how, in tests. */
  async pause(ms, wait = null) {
    let timer;
    if (ms > 0 && !this.stopped) await Promise.race([wait ? wait(ms) : new Promise((r) => (timer = setTimeout(r, ms))), this.end.promise]);
    clearTimeout(timer);
    if (this.stopped) throw new Cancelled();
  }
}

/** A failure that is a broken connection, not a timeout or an answer. */
const broken = (ex) => ['connection reset', 'broken pipe', 'connection aborted', 'connection closed early'].includes(netLog.classify(ex));

/** Dropped: broken before any answer, while the request was still being written (sentAt 0) or within DROP_MS after. */
const dropped = (ex, status, sentAt, now) => status === 0 && broken(ex) && (sentAt === 0 || now - sentAt <= LIMITS.DROP_MS);

const AGENTS = { http: new http.Agent({ keepAlive: true, timeout: 60_000 }), https: new https.Agent({ keepAlive: true, timeout: 60_000 }) };

/**
 * Sends body (a string, or null) and reads the answer: { status, text, headers { get(name) } }. Throws
 * Cancelled, Dropped, or the connection's own error (a TimeoutError once the answer took too long).
 */
function exchange(url, { method, headers, body, readMs = LIMITS.READ_MS, net, control = new Control(0) }) {
  const payload = body === null || body === undefined ? null : Buffer.from(body, 'utf8'),
    secure = String(url).startsWith('https:'),
    own = payload !== null && payload.length > LARGE;
  if (payload) net.sent(payload.length);
  return new Promise((resolve, reject) => {
    let status = 0,
      sentAt = 0,
      written = 0,
      open = false,
      over = false,
      timer = null;
    const total = payload ? payload.length : 0;
    const went = () => `${netLog.size(written)} of ${netLog.size(total)}`;
    const req = (secure ? https : http).request(url, {
      method,
      headers: { ...headers, ...(payload && { 'Content-Length': total }) },
      agent: own ? false : AGENTS[secure ? 'https' : 'http'],
    });
    const watch = (ms, what) => {
      clearTimeout(timer);
      timer = setTimeout(() => done(what()), ms);
    };
    const done = (ex, answer) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      control.using(null);
      if (!ex) return resolve(answer);
      req.destroy();
      if (control.cancelled()) {
        if (payload) net.note(`stopped (${went()} sent)`);
        return reject(new Cancelled(ex));
      }
      if (ex.stalled || (open && !sentAt && !status)) {
        // Any failure while the body was going out: the request never arrived whole.
        net.note(ex.stalled ? `upload stalled ${Math.round(LIMITS.STALL_MS / 1000)} s (${went()} sent)` : `broke off while sending (${went()} sent)`);
        return reject(new Dropped(ex));
      }
      const now = Date.now();
      // On an upload's own connection a break after it was written can't be one the network forgot while
      // idle: the other side may have it all, so it's never tried again.
      if (status || (own && sentAt) || !dropped(ex, status, sentAt, now)) {
        if (!status && sentAt && broken(ex)) net.note(`broke off ${now - sentAt} ms after sending; not tried again, it may have started`);
        return reject(ex);
      }
      net.note(sentAt ? `broke off ${now - sentAt} ms after sending` : `broke off while sending (${went()} sent)`);
      reject(new Dropped(ex));
    };
    const slow = () => Object.assign(new Error('no answer in time'), { name: 'TimeoutError' });
    control.using(() => done(new Error('stopped')));
    if (over) return;
    watch(LIMITS.CONNECT_MS, () => Object.assign(new Error('connect timeout'), { code: 'ETIMEDOUT' }));
    req.on('error', (ex) => done(ex));
    req.on('response', (res) => {
      status = res.statusCode;
      net.status(status);
      sentAt = sentAt || Date.now();
      const parts = [];
      watch(readMs, slow);
      res.on('data', (d) => {
        parts.push(d);
        watch(readMs, slow);
      });
      res.on('error', (ex) => done(ex));
      res.on('aborted', () => done(Object.assign(new Error('other side closed'), { code: 'ECONNRESET' })));
      res.on('end', () => {
        const all = Buffer.concat(parts);
        net.received(all.length);
        done(null, { status, text: all.toString('utf8'), headers: { get: (name) => res.headers[name.toLowerCase()] ?? null } });
      });
    });
    const out = () => {
      if (over || status) return;
      sentAt = Date.now();
      control.awaiting(); // Stop trying from now on lets the answer come.
      watch(readMs, slow);
    };
    const write = () => {
      if (over) return;
      open = true;
      if (!payload) return req.end(out);
      watch(LIMITS.STALL_MS, () => Object.assign(new Error('upload stalled'), { stalled: true }));
      const piece = payload.subarray(written, written + PIECE);
      req.write(piece, (ex) => {
        if (ex) return done(ex);
        written += piece.length;
        if (written < total) write();
        else req.end(out);
      });
    };
    req.on('socket', (socket) => {
      const ready = secure ? 'secureConnect' : 'connect';
      if (socket.connecting || (secure && !socket.authorized && !socket.encrypted)) socket.once(ready, write);
      else write();
    });
  });
}

module.exports = { exchange, Control, Cancelled, Dropped, dropped, broken, LIMITS };
