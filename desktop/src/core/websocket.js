'use strict';
// What the app uses of WebSocket.java, over the `ws` package: a connection to a live service, with
// its handshake and its end in the network log.

const crypto = require('crypto');
const WebSocket = require('ws');
const netLog = require('./net-log');

/** The Sec-WebSocket-Accept a server answers a key with (for test servers). */
function expectedAccept(key) {
  return crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
}

/**
 * Opens a WebSocket (the `ws` package; the Android app had its own client): text and binary out,
 * text messages to listener.message(text), listener.ended(code, why) once when it ends ("closed"
 * when we closed it). Resolves once it's open; rejects with "HTTP 401 Unauthorized: <what it
 * said>" when the upgrade is refused, or after timeoutMs (also a TLS handshake that stalls).
 */
function openSocket(url, headers, listener, timeoutMs, what = 'live transcription') {
  // In the network log: the upgrade (101 or why not), then how it closed and how long it was open.
  const net = netLog.begin(what + ' connect', 'GET', url);
  let openedAt = 0;
  return new Promise((resolve, reject) => {
    let settled = false,
      ended = false,
      error = null;
    const ws = new WebSocket(url, { headers, handshakeTimeout: timeoutMs, perMessageDeflate: false, followRedirects: false });
    const fail = (ex) => {
      if (settled) return;
      net.fail(ex instanceof Error ? ex : new Error(String(ex)));
      net.end();
      settled = true;
      ended = true;
      try {
        ws.terminate();
      } catch {
        /* Failed anyway. */
      }
      reject(/Sec-WebSocket|Upgrade header/i.test(String(ex && ex.message)) ? new Error('not a WebSocket') : ex instanceof Error ? ex : new Error(String(ex)));
    };
    ws.on('unexpected-response', (req, res) => {
      // What the provider said, for the log (its body may say why: a bad key, no credit).
      let said = '';
      net.status(res.statusCode);
      const status = `HTTP ${res.statusCode}${res.statusMessage ? ' ' + res.statusMessage : ''}`;
      const done = () => {
        clearTimeout(timer);
        res.destroy();
        req.destroy();
        said = said.trim();
        fail(new Error(status + (said ? ': ' + said : '')));
      };
      const timer = setTimeout(done, 1000);
      res.on('data', (d) => {
        said += d.toString('utf8');
        if (said.length >= 512) {
          said = said.slice(0, 512);
          done();
        }
      });
      res.on('end', done);
      res.on('error', done);
    });
    ws.on('error', (ex) => {
      if (!settled) return fail(ex);
      error = ex;
    });
    // Every frame read, pongs included: a connection that answers nothing is noticed (watch).
    let lastFrameAt = Date.now();
    let ponged = 0;
    ws.on('pong', (d) => {
      lastFrameAt = Date.now();
      ponged = Math.max(ponged, Number(d.toString()) || 0);
    });
    ws.on('ping', () => (lastFrameAt = Date.now()));
    ws.on('message', (data, isBinary) => {
      lastFrameAt = Date.now();
      if (isBinary || ended || !listener) return;
      listener.message(data.toString('utf8'));
    });
    ws.on('close', (code, reason) => {
      if (!settled) return fail(new Error('the connection was lost'));
      const first = !ended;
      ended = true;
      let why = reason ? reason.toString('utf8') : '';
      if (code === 1006) why = error ? String(error.message).toLowerCase() : 'the connection was lost';
      const open = Date.now() - openedAt;
      // The provider's close reason is a status line ("session expired"), cut short; never what was said.
      const reasonShort = reason ? reason.toString('utf8').replace(/\s+/g, ' ').slice(0, 60) : '';
      netLog.event(
        what + ' closed',
        url,
        !first ? 'closed by the app' : code === 1006 ? (error ? netLog.classify(error) : 'connection lost') : 'code ' + code + (reasonShort ? ' ' + reasonShort : ''),
        '',
        'open ' + Math.round(open / 1000) + ' s',
      );
      if (listener) listener.ended(code, first ? why : 'closed');
    });
    ws.on('open', () => {
      if (settled) return;
      net.status(101).end();
      openedAt = Date.now();
      lastFrameAt = openedAt;
      settled = true;
      resolve({
        send(data) {
          if (ended || ws.readyState !== WebSocket.OPEN) throw new Error('closed');
          ws.send(data, { binary: typeof data !== 'string' });
        },
        open: () => !ended && ws.readyState === WebSocket.OPEN,
        /** Closes it at once (that ends the provider's session); the listener hears "closed". */
        close() {
          // No close handshake, which could wait behind a full send buffer on a dead network.
          ended = true;
          ws.terminate();
        },
        /** Bytes waiting to go out. */
        buffered: () => ws.bufferedAmount,
        /** When a frame last came from the other end (Date.now()). */
        lastFrameAt: () => lastFrameAt,
        /** number: which ping it is, for ponged(). */
        ping(number = 0) {
          if (ended || ws.readyState !== WebSocket.OPEN) return;
          ws.ping(number ? String(number) : undefined);
        },
        /** The newest numbered ping that was answered. */
        ponged: () => ponged,
      });
    });
  });
}

module.exports = { openSocket, expectedAccept };
