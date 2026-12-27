'use strict';
// The few things the app needs from an X server, spoken directly over its socket (the core protocol
// and XTEST): which window has the keyboard, which keys are held, and key presses. No libX11 or
// libXtst has to be there, an error is an answer rather than the end of the process, and it never
// blocks the app. Works on X11 desktops and, for X11 programs only, under XWayland.

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const KEYSYM = { Shift_L: 0xffe1, Control_L: 0xffe3, Insert: 0xff63, v: 0x76 };
/** Held keys that would change a key press: Shift, Control, Alt, Super, AltGr, Meta. */
const MODIFIERS = new Set([0xffe1, 0xffe2, 0xffe3, 0xffe4, 0xffe7, 0xffe8, 0xffe9, 0xffea, 0xffeb, 0xffec, 0xfe03]);
const pad = (n) => (4 - (n % 4)) % 4;

/** ":1.0" → where to connect. */
function parseDisplay(display) {
  const m = /^(?:([^:/]*)(?:\/unix)?)?:(\d+)(?:\.\d+)?$/.exec(String(display || ''));
  return m ? { host: m[1] === 'unix' ? '' : m[1] || '', number: Number(m[2]) } : null;
}

/** The MIT-MAGIC-COOKIE-1 for this display out of an Xauthority file, or null. */
function cookie(bytes, number, hostname = os.hostname()) {
  let at = 0, other = null;
  const field = () => {
    const n = bytes.readUInt16BE(at);
    at += 2 + n;
    return bytes.subarray(at - n, at);
  };
  try {
    while (at < bytes.length) {
      const family = bytes.readUInt16BE(at);
      at += 2;
      const address = field().toString(), num = field().toString(), name = field().toString(), data = field();
      if (name !== 'MIT-MAGIC-COOKIE-1' || (num && num !== String(number))) continue;
      if (family === 256 && address === hostname) return data;
      other = other || data;
    }
  } catch {
    /* A file cut short: what was found counts. */
  }
  return other;
}

class X11 {
  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.sequence = 0;
    this.waiting = new Map();
    this.atoms = new Map();
  }

  static async open(display = process.env.DISPLAY, { timeoutMs = 3000 } = {}) {
    const d = parseDisplay(display);
    if (!d) throw new Error(`no X display (${display || 'DISPLAY is not set'})`);
    const file = `/tmp/.X11-unix/X${d.number}`;
    const options = d.host ? { host: d.host, port: 6000 + d.number } : { path: fs.existsSync(file) ? file : `\0${file}` };
    const socket = net.connect(options);
    const x = new X11(socket);
    let auth = null;
    try {
      auth = cookie(fs.readFileSync(process.env.XAUTHORITY || path.join(os.homedir(), '.Xauthority')), d.number);
    } catch {
      /* None: many servers let the same user in without. */
    }
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => fail(new Error('the X server gives no answer')), timeoutMs);
      const fail = (e) => {
        clearTimeout(timer);
        socket.destroy();
        reject(e);
        x.closed(e);
      };
      socket.on('error', fail);
      socket.on('close', () => fail(new Error('the X server closed the connection')));
      socket.on('connect', () => socket.write(hello(auth)));
      x.onSetup = (why) => {
        clearTimeout(timer);
        if (why) fail(new Error(why));
        else resolve();
      };
      socket.on('data', (b) => x.data(b));
    });
    socket.unref();
    return x;
  }

  close() {
    this.socket.destroy();
  }

  closed(e) {
    this.dead = this.dead || e;
    for (const w of this.waiting.values()) w.reject(this.dead);
    this.waiting.clear();
  }

  data(b) {
    this.buffer = Buffer.concat([this.buffer, b]);
    if (!this.setup) {
      if (this.buffer.length < 8) return;
      const size = 8 + this.buffer.readUInt16LE(6) * 4;
      if (this.buffer.length < size) return;
      const s = this.buffer.subarray(0, size);
      this.buffer = this.buffer.subarray(size);
      if (s[0] !== 1) return this.onSetup('the X server refused: ' + s.toString('latin1', 8, 8 + (s[1] || 0)).trim());
      const vendor = s.readUInt16LE(24), formats = s[29];
      this.setup = { minKey: s[34], maxKey: s[35], root: s.readUInt32LE(40 + vendor + pad(vendor) + formats * 8) };
      this.onSetup('');
    }
    while (this.buffer.length >= 32) {
      const kind = this.buffer[0];
      const size = kind === 1 ? 32 + this.buffer.readUInt32LE(4) * 4 : 32;
      if (this.buffer.length < size) return;
      const m = Buffer.from(this.buffer.subarray(0, size));
      this.buffer = this.buffer.subarray(size);
      if (kind > 1) continue; // An event: none are asked for.
      const n = m.readUInt16LE(2), w = this.waiting.get(n);
      this.waiting.delete(n);
      if (w && kind === 1) w.resolve(m);
      else if (w) w.reject(new Error(`X error ${m[1]}`));
    }
  }

  /** A request; answer: it has a reply. body: a Buffer whose length is a multiple of 4. */
  request(opcode, detail, body = Buffer.alloc(0), answer = true) {
    if (this.dead) return Promise.reject(this.dead);
    const head = Buffer.alloc(4);
    head[0] = opcode;
    head[1] = detail;
    head.writeUInt16LE(1 + body.length / 4, 2);
    this.sequence = (this.sequence + 1) & 0xffff;
    const n = this.sequence;
    this.socket.write(Buffer.concat([head, body]));
    return answer ? new Promise((resolve, reject) => this.waiting.set(n, { resolve, reject })) : Promise.resolve();
  }

  async atom(name) {
    if (!this.atoms.has(name)) {
      const b = Buffer.alloc(4 + name.length + pad(name.length));
      b.writeUInt16LE(name.length, 0);
      b.write(name, 4, 'latin1');
      this.atoms.set(name, (await this.request(16, 0, b)).readUInt32LE(8));
    }
    return this.atoms.get(name);
  }

  async property(window, name) {
    const b = Buffer.alloc(20);
    b.writeUInt32LE(window, 0);
    b.writeUInt32LE(await this.atom(name), 4);
    b.writeUInt32LE(256, 16);
    const r = await this.request(20, 0, b);
    return r.subarray(32, 32 + r.readUInt32LE(16) * (r[1] / 8 || 0));
  }

  /** The window you're typing in: { window, cls (its program's class), pid }. window 0: none. */
  async front() {
    const active = await this.property(this.setup.root, '_NET_ACTIVE_WINDOW').catch(() => Buffer.alloc(0));
    let window = active.length >= 4 ? active.readUInt32LE(0) : 0;
    if (!window) window = (await this.request(43, 0)).readUInt32LE(8); // Without a window manager: who has the focus.
    // The class is on the program's outer window; the focus may be in one inside it.
    for (let w = window; w > 1 && w !== this.setup.root; ) {
      try {
        const cls = (await this.property(w, 'WM_CLASS')).toString('latin1').split('\0').filter(Boolean);
        const pid = await this.property(w, '_NET_WM_PID');
        if (cls.length) return { window, cls: cls.pop(), pid: pid.length >= 4 ? pid.readUInt32LE(0) : 0 };
        const q = Buffer.alloc(4);
        q.writeUInt32LE(w, 0);
        w = (await this.request(15, 0, q)).readUInt32LE(12);
      } catch {
        break; // It closed meanwhile.
      }
    }
    return { window: window > 1 && window !== this.setup.root ? window : 0, cls: '', pid: 0 };
  }

  /** keysym → keycode, from the keyboard's layout now (it can change at any time). */
  async keys() {
    const { minKey, maxKey } = this.setup;
    const b = Buffer.alloc(4);
    b[0] = minKey;
    b[1] = maxKey - minKey + 1;
    const r = await this.request(101, 0, b);
    const per = r[1], codes = new Map(), modifiers = new Set();
    for (let i = 0; i < b[1] * per; i++) {
      const sym = r.readUInt32LE(32 + i * 4), code = minKey + Math.floor(i / per);
      if (sym && !codes.has(sym)) codes.set(sym, code);
      if (MODIFIERS.has(sym)) modifiers.add(code);
    }
    return { codes, modifiers };
  }

  /** The modifier keys held right now, as keycodes. */
  async held(keys) {
    const r = await this.request(44, 0);
    return [...keys.modifiers].filter((code) => r[8 + (code >> 3)] & (1 << (code & 7)));
  }

  /** Key presses through XTEST: [[keycode, down]…]. Resolves once the server has done them. */
  async press(steps) {
    if (!this.xtest) {
      const b = Buffer.alloc(12);
      b.writeUInt16LE(5, 0);
      b.write('XTEST', 4, 'latin1');
      const r = await this.request(98, 0, b);
      if (!r[8]) throw new Error('this X server has no XTEST');
      this.xtest = r[9];
    }
    for (const [code, down] of steps) {
      const b = Buffer.alloc(32);
      b[0] = down ? 2 : 3;
      b[1] = code;
      this.request(this.xtest, 2, b, false);
    }
    await this.request(43, 0); // A question behind them: answered when they're through.
  }

  /** Presses them together: down in this order, up in the other. */
  async chord(names, keys) {
    const codes = names.map((n) => keys.codes.get(KEYSYM[n]));
    if (codes.some((c) => !c)) throw new Error(`this keyboard layout has no ${names.join('+')}`);
    await this.press([...codes.map((c) => [c, true]), ...codes.slice().reverse().map((c) => [c, false])]);
  }
}

function hello(auth) {
  const name = auth ? 'MIT-MAGIC-COOKIE-1' : '';
  const b = Buffer.alloc(12);
  b[0] = 0x6c; // Little-endian.
  b.writeUInt16LE(11, 2);
  b.writeUInt16LE(name.length, 6);
  b.writeUInt16LE(auth ? auth.length : 0, 8);
  return auth ? Buffer.concat([b, Buffer.from(name), Buffer.alloc(pad(name.length)), auth, Buffer.alloc(pad(auth.length))]) : b;
}

module.exports = { X11, parseDisplay, cookie, KEYSYM };
