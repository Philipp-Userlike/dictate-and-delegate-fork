'use strict';
// Port of FakeLink.java. The other end of a link, for the tests: the protocol's mailbox (numbered items
// kept until the app is past them, a message taken once however often it comes) over real sockets,
// which can be cut, played dead or made to refuse at any moment. It answers nothing by itself.

const http = require('http');
const { WebSocketServer } = require('ws');
const { SerialQueue, waitFor } = require('../../src/core/util');

const KEY = 'test-key';

async function linkServer({ port = 0 } = {}) {
  const items = new Map();
  let n = 0,
    peer = null;
  const s = {
    /** What came, in order, each once (by its ID), and every frame as it came. */
    taken: [],
    frames: [],
    files: new Map(),
    /** Whatever broke the protocol. */
    wrong: [],
    connections: 0,
    box: 'box-1',
    name: 'Ada',
    open: 'https://example.org/chat',
    key: KEY,
    /** What a file is answered with instead, 0 for as it should be. */
    fileStatus: 0,
    /** Not empty: the key is an invitation; this one comes with the welcome and, once used, is the only one. */
    newKey: '',
    accepts: ['files', 'report', 'data', 'meeting'],
    /** The connection is cut when this holds for a frame, before it's taken; or after it is, before its "got". May be a promise: a slow line. */
    cutBefore: () => false,
    cutAfter: () => false,
    /** The reason a frame is refused with, null when it isn't; again: trying later helps. */
    refuse: () => null,
    refuseAgain: false,
    refuseVersion: false,
    mute: false,
    down: false,
    /** Called with each frame taken. */
    onTaken: () => {},

    link: () => 'http://127.0.0.1:' + s.port + '/#' + s.key,
    connected: () => peer !== null,
    cut() {
      if (peer) peer.ws._socket.resetAndDestroy(); // Reset, as a lost network ends it.
      peer = null;
    },
    /** Replaces the connection, as another device with the same key would. */
    replace() {
      if (peer) peer.ws.close(4409, 'replaced');
      peer = null;
    },
    item(t, to, call, text, more = {}) {
      return s.put({ t, to, call, text, ...more });
    },
    put(o) {
      Object.assign(o, { n: ++n, at: Date.now() });
      items.set(n, o);
      if (peer) peer.send(o);
      return n;
    },
    state(to, what, why = null) {
      if (peer) peer.send({ t: 'state', to, what, why });
    },
    of: (t) => s.taken.filter((f) => f.t === t),
    /** "call started", "said Hello", "heard [3]", "call ended", in the order they were taken. */
    story: () =>
      s.taken.map((f) => {
        if (f.t === 'call' || f.t === 'meeting') return f.t + ' ' + f.state;
        if (f.t === 'said') return 'said ' + f.text;
        if (f.t === 'heard') return 'heard ' + JSON.stringify(f.ns);
        if (f.t === 'transcript') return 'part ' + f.part + (f.now ? ' now' : '') + ': ' + f.text;
        return f.t;
      }),
    until: (what) =>
      waitFor(() => s.story().includes(what), 10_000, what).catch(() => {
        throw new Error('never came: ' + what + ', only ' + s.story());
      }),
    async close() {
      s.cut();
      for (const c of wss.clients) c.terminate();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };

  /** False: refused already. */
  function let_in(req, refuse) {
    const auth = req.headers.authorization;
    if (s.newKey && auth === 'Bearer ' + s.newKey) {
      s.key = s.newKey;
      s.newKey = '';
    }
    if (auth === 'Bearer ' + s.key) return true;
    refuse(401);
    return false;
  }

  const server = http.createServer((req, res) => {
    if (s.down) return req.socket.destroy();
    const answer = (status) => res.writeHead(status, { Connection: 'close' }).end();
    if (!let_in(req, answer)) return;
    if (req.method !== 'PUT' || !req.url.startsWith('/v1/files/')) return answer(404);
    const parts = [];
    req.on('data', (d) => parts.push(d));
    req.on('end', () => {
      if (s.fileStatus) return answer(s.fileStatus);
      s.files.set(req.url.slice(10), Buffer.concat(parts));
      answer(201);
    });
  });
  const wss = new WebSocketServer({ noServer: true, autoPong: false, maxPayload: 32_000_000 });
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    if (s.down) return socket.destroy();
    const refuse = (status) => socket.end('HTTP/1.1 ' + status + ' x\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    if (!let_in(req, refuse)) return;
    if (req.url !== '/v1/ws') return refuse(404);
    wss.handleUpgrade(req, socket, head, (ws) => {
      const p = { ws, hello: false, over: false, send: (o) => !s.mute && ws.readyState === 1 && ws.send(JSON.stringify(o)) };
      const line = new SerialQueue(); // One after the other, pings too: a frame that takes long holds up the rest.
      ws.on('error', () => {});
      ws.on('close', () => peer === p && (peer = null));
      ws.on('ping', (d) => line.run(() => !s.mute && !p.over && ws.readyState === 1 && ws.pong(d)));
      ws.on('message', (raw) =>
        line.run(async () => {
          if (s.mute || p.over) return;
          let f;
          try {
            f = JSON.parse(raw);
          } catch {
            return void s.wrong.push('not JSON: ' + raw);
          }
          if (!(await frame(p, f))) p.over = true;
        }),
      );
    });
  });

  const cut = (p) => {
    p.ws._socket.resetAndDestroy();
    if (peer === p) peer = null;
    return false;
  };

  /** False: this connection is over. */
  async function frame(p, f) {
    s.frames.push(f);
    if (await s.cutBefore(f)) return cut(p);
    if (!p.hello) {
      if (f.t !== 'hello') s.wrong.push('first frame: ' + JSON.stringify(f));
      p.hello = true;
      if (s.refuseVersion) {
        p.send({ t: 'refused', why: 'it speaks version 2', again: false });
        p.ws.close(4400, 'version');
        return false;
      }
      if (peer && peer !== p) peer.ws.close(4409, 'replaced');
      peer = p;
      s.connections++;
      p.send({ t: 'welcome', v: 1, box: s.box, n, name: s.name, open: s.open, accepts: s.accepts, ...(s.newKey && { key: s.newKey }) });
      if (f.box === s.box) for (const [k, o] of items) if (k > f.after) p.send(o);
      return (await s.cutAfter(f)) ? cut(p) : true;
    }
    if (f.t === 'past') {
      for (const k of [...items.keys()]) if (k <= f.n) items.delete(k);
      return true;
    }
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(f.id || '')) s.wrong.push('id: ' + JSON.stringify(f));
    const why = s.refuse(f);
    if (why !== null) {
      p.send({ t: 'refused', id: f.id, why, again: s.refuseAgain });
      return true;
    }
    const known = s.taken.find((x) => x.id === f.id);
    if (known && JSON.stringify(known) !== JSON.stringify(f)) s.wrong.push('another text with the same id: ' + JSON.stringify(known) + ' / ' + JSON.stringify(f));
    if (!known) {
      s.taken.push(f);
      await s.onTaken(f);
    }
    if (await s.cutAfter(f)) return cut(p);
    p.send({ t: 'got', id: f.id });
    return true;
  }

  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  s.port = server.address().port;
  return s;
}

module.exports = { linkServer, KEY };
