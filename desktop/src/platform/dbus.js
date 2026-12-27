'use strict';
// A small D-Bus client over the session bus's socket: calls, answers and signals, with the types the
// desktop portals use. No dependency, as x11.js.

const net = require('net');
const os = require('os');
const EventEmitter = require('events');

const ALIGN = { y: 1, g: 1, v: 1, n: 2, q: 2, b: 4, i: 4, u: 4, s: 4, o: 4, a: 4, x: 8, t: 8, d: 8, '(': 8, '{': 8 };
/** A value for a variant, with its type: V('u', 2). */
class Variant {
  constructor(type, value) {
    Object.assign(this, { type, value });
  }
}
const V = (type, value) => new Variant(type, value);

/** The first complete type in a signature. */
function first(sig) {
  if (sig[0] === 'a') return 'a' + first(sig.slice(1));
  const close = { '(': ')', '{': '}' }[sig[0]];
  if (!close) return sig[0];
  let depth = 0;
  for (let i = 0; i < sig.length; i++) {
    if (sig[i] === sig[0]) depth++;
    if (sig[i] === close && !--depth) return sig.slice(0, i + 1);
  }
  throw new Error('signature ' + sig);
}
function types(sig) {
  const out = [];
  while (sig) {
    out.push(first(sig));
    sig = sig.slice(out[out.length - 1].length);
  }
  return out;
}

class Writer {
  constructor() {
    this.b = [];
  }
  pad(n) {
    while (this.b.length % n) this.b.push(0);
  }
  num(n, bytes) {
    this.pad(bytes);
    const b = Buffer.alloc(8);
    if (bytes === 8) b.writeBigInt64LE(BigInt.asIntN(64, BigInt(n)));
    else b.writeInt32LE(n | 0);
    this.b.push(...b.subarray(0, bytes));
  }
  put(type, v) {
    const c = type[0];
    if (c === 'y') this.b.push(v & 255);
    else if (c === 'b') this.num(v ? 1 : 0, 4);
    else if (c === 'n' || c === 'q') this.num(v, 2);
    else if (c === 'i' || c === 'u') this.num(v, 4);
    else if (c === 'x' || c === 't') this.num(v, 8);
    else if (c === 'd') {
      this.pad(8);
      const b = Buffer.alloc(8);
      b.writeDoubleLE(v);
      this.b.push(...b);
    } else if (c === 's' || c === 'o') {
      const b = Buffer.from(String(v), 'utf8');
      this.num(b.length, 4);
      this.b.push(...b, 0);
    } else if (c === 'g') this.b.push(v.length, ...Buffer.from(v), 0);
    else if (c === 'v') {
      this.put('g', v.type);
      this.put(v.type, v.value);
    } else if (c === '(') {
      this.pad(8);
      types(type.slice(1, -1)).forEach((t, i) => this.put(t, v[i]));
    } else if (c === 'a') {
      const of = type.slice(1);
      this.num(0, 4);
      const at = this.b.length - 4;
      this.pad(ALIGN[of[0]]);
      const from = this.b.length;
      if (of[0] === '{') {
        const [k, value] = types(of.slice(1, -1));
        for (const [key, one] of Object.entries(v)) {
          this.pad(8);
          this.put(k, key);
          this.put(value, one);
        }
      } else for (const one of v) this.put(of, one);
      const n = Buffer.alloc(4);
      n.writeUInt32LE(this.b.length - from);
      for (let i = 0; i < 4; i++) this.b[at + i] = n[i];
    } else throw new Error('type ' + type);
  }
}

class Reader {
  constructor(b, little = true) {
    Object.assign(this, { b, at: 0, le: little });
  }
  num(bytes, signed) {
    this.at = Math.ceil(this.at / bytes) * bytes;
    const at = this.at;
    this.at += bytes;
    if (bytes === 8) return Number(this.b[(signed ? 'readBigInt64' : 'readBigUInt64') + (this.le ? 'LE' : 'BE')](at));
    return this.b[(signed ? 'readInt' : 'readUInt') + (this.le ? 'LE' : 'BE')](at, bytes);
  }
  get(type) {
    const c = type[0];
    if (c === 'y') return this.b[this.at++];
    if (c === 'b') return !!this.num(4);
    if (c === 'n' || c === 'q') return this.num(2, c === 'n');
    if (c === 'i' || c === 'u') return this.num(4, c === 'i');
    if (c === 'h') return this.num(4);
    if (c === 'x' || c === 't') return this.num(8, c === 'x');
    if (c === 'd') {
      this.at = Math.ceil(this.at / 8) * 8 + 8;
      return this.b[this.le ? 'readDoubleLE' : 'readDoubleBE'](this.at - 8);
    }
    if (c === 's' || c === 'o' || c === 'g') {
      const n = c === 'g' ? this.b[this.at++] : this.num(4);
      this.at += n + 1;
      return this.b.toString('utf8', this.at - n - 1, this.at - 1);
    }
    if (c === 'v') return this.get(this.get('g'));
    if (c === '(') {
      this.at = Math.ceil(this.at / 8) * 8;
      return types(type.slice(1, -1)).map((t) => this.get(t));
    }
    if (c === 'a') {
      const of = type.slice(1), n = this.num(4);
      this.at = Math.ceil(this.at / ALIGN[of[0]]) * ALIGN[of[0]];
      const end = this.at + n;
      if (of[0] === '{') {
        const out = {}, [k, value] = types(of.slice(1, -1));
        while (this.at < end) {
          this.at = Math.ceil(this.at / 8) * 8;
          const key = this.get(k);
          out[key] = this.get(value);
        }
        return out;
      }
      const out = [];
      while (this.at < end) out.push(this.get(of));
      return out;
    }
    throw new Error('type ' + type);
  }
}

/** Where the session bus is. */
function address(env = process.env, uid = process.getuid()) {
  for (const one of (env.DBUS_SESSION_BUS_ADDRESS || `unix:path=${env.XDG_RUNTIME_DIR || '/run/user/' + uid}/bus`).split(';')) {
    const part = Object.fromEntries((/^unix:(.*)$/.exec(one) || ['', ''])[1].split(',').map((p) => p.split('=')));
    if (part.path) return decodeURIComponent(part.path);
    if (part.abstract) return '\0' + decodeURIComponent(part.abstract);
  }
  throw new Error("the session bus's address isn't a socket");
}

class DBus extends EventEmitter {
  /** Connects to the session bus. Emits 'signal' ({ path, iface, member, args, sender }) and 'close'. */
  static open(path = address()) {
    return new Promise((resolve, reject) => {
      const bus = new DBus(), socket = (bus.socket = net.connect({ path }));
      Object.assign(bus, { serial: 1, waiting: new Map(), buffer: Buffer.alloc(0), ready: false, dead: false });
      const fail = (e) => {
        bus.dead = true;
        reject(e);
        for (const w of bus.waiting.values()) w.reject(e);
        bus.waiting.clear();
        bus.emit('close');
      };
      socket.on('error', fail);
      socket.on('close', () => bus.dead || fail(new Error('the session bus closed the connection')));
      socket.on('connect', () => socket.write(`\0AUTH EXTERNAL ${Buffer.from(String(process.getuid ? process.getuid() : os.userInfo().uid)).toString('hex')}\r\n`));
      socket.on('data', (d) => {
        bus.buffer = Buffer.concat([bus.buffer, d]);
        if (!bus.ready) {
          const end = bus.buffer.indexOf('\r\n');
          if (end < 0) return;
          const line = bus.buffer.toString('utf8', 0, end);
          bus.buffer = bus.buffer.subarray(end + 2);
          if (!line.startsWith('OK')) return fail(new Error('the session bus refused: ' + line));
          bus.ready = true;
          socket.write('BEGIN\r\n');
          bus.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'Hello').then(([name]) => {
            bus.name = name;
            resolve(bus);
          }, fail);
        }
        try {
          bus.read();
        } catch (e) {
          fail(e);
        }
      });
      socket.unref();
    });
  }

  call(to, path, iface, member, sig = '', args = [], { ms = 10_000 } = {}) {
    if (this.dead) return Promise.reject(new Error('the session bus is gone'));
    const body = new Writer();
    types(sig).forEach((t, i) => body.put(t, args[i]));
    const serial = this.serial++, w = new Writer();
    w.b.push(108 /* l: little endian */, 1 /* a call */, 0, 1);
    w.num(body.b.length, 4);
    w.num(serial, 4);
    w.put('a(yv)', [[1, V('o', path)], [2, V('s', iface)], [3, V('s', member)], [6, V('s', to)], ...(sig ? [[8, V('g', sig)]] : [])]);
    w.pad(8);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => (this.waiting.delete(serial), reject(new Error(`${member}: no answer`))), ms);
      this.waiting.set(serial, { resolve: (v) => (clearTimeout(timer), resolve(v)), reject: (e) => (clearTimeout(timer), reject(e)) });
      this.socket.write(Buffer.concat([Buffer.from(w.b), Buffer.from(body.b)]));
    });
  }

  match(rule) {
    return this.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'AddMatch', 's', [rule]);
  }

  async property(to, path, iface, name) {
    return (await this.call(to, path, 'org.freedesktop.DBus.Properties', 'Get', 'ss', [iface, name]))[0];
  }

  read() {
    for (;;) {
      const b = this.buffer;
      if (b.length < 16) return;
      const r = new Reader(b, b[0] === 108);
      r.at = 4;
      const length = r.num(4), serial = r.num(4), fields = r.num(4), head = Math.ceil((16 + fields) / 8) * 8;
      if (b.length < head + length) return;
      r.at = 12;
      const h = Object.fromEntries(r.get('a(yv)'));
      const body = new Reader(Buffer.from(b.subarray(head, head + length)), b[0] === 108);
      this.buffer = b.subarray(head + length);
      const args = types(h[8] || '').map((t) => body.get(t));
      if (b[1] === 4) this.emit('signal', { path: h[1], iface: h[2], member: h[3], sender: h[7], args, serial });
      const w = (b[1] === 2 || b[1] === 3) && this.waiting.get(h[5]);
      if (!w) continue;
      this.waiting.delete(h[5]);
      if (b[1] === 2) w.resolve(args);
      else w.reject(Object.assign(new Error(typeof args[0] === 'string' ? args[0] : h[4]), { name: h[4] }));
    }
  }

  close() {
    this.dead = true;
    this.socket.destroy();
  }
}

module.exports = { DBus, V, Writer, Reader, address, types };
