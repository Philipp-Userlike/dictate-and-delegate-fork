'use strict';
// The keys on Windows and Linux: encrypted with the system's own protection (DPAPI; the keyring of
// GNOME or KDE) where there is one, else in a file only your user can read, as on the Mac.
//
// A key is never lost over a keyring: what can't be opened now (locked, gone, no answer) stays in
// the file as it is, is tried again, and is named; a key is only taken out of one file once it's
// written to the other; and what was just encrypted is read back before it counts as kept.
//
// secrets-sealed.json: { name: base64 }; secrets.json: { name: value }. Each key is in one of them.

const fs = require('fs');
const path = require('path');
const { withTimeout } = require('../core/util');

const PLAIN = 'secrets.json';
const SEALED = 'secrets-sealed.json';
/** A locked keyring asks for its password: the start doesn't wait longer than this for it. */
const OPEN_MS = 8000;

class SealedVault {
  /**
   * safe: Electron's safeStorage; protection(): the name of what protects ("Windows", "the GNOME
   * keyring") or '' when there is none; onOpened(names): keys that could be read later after all.
   */
  constructor(dir, { log = () => {}, safe = null, protection = () => '', openMs = OPEN_MS, onOpened = () => {} } = {}) {
    Object.assign(this, { dir, log, safe, protection, openMs, onOpened });
    this.values = new Map();
    this.sealed = new Map(); // name → base64, as in the file; also those that can't be opened.
    this.locked = new Map(); // name → why it can't be opened now.
    this.protects = ''; // What protects new keys; '' = the plain file.
    this.writes = Promise.resolve();
    // As FileVault has them, for the app's start.
    this.unmoved = [];
    this.moved = 0;
  }

  async load() {
    const plain = this.read(PLAIN);
    for (const [k, v] of Object.entries(plain)) this.values.set(k, v);
    // In both only when it couldn't be encrypted the last time, or the app ended in between: the plain one is newer.
    for (const [k, v] of Object.entries(this.read(SEALED))) if (!this.values.has(k)) this.sealed.set(k, v);
    const opening = this.open();
    try {
      await withTimeout(opening, this.openMs, 'no answer');
    } catch (e) {
      for (const n of this.sealed.keys()) if (!this.values.has(n) && !this.locked.has(n)) this.locked.set(n, 'the keyring is locked or gives no answer');
      this.log(`vault: ${this.locked.size} key(s) wait for the system's keyring (${e.message})`);
      opening.then(
        () => this.log('vault: the keyring answered later'),
        (x) => this.log(`vault: ${x.message}`),
      );
    }
    // Keys from the plain file go under the system's protection, once.
    if (this.protects && Object.keys(plain).length) this.queue('not encrypted');
  }

  /** Reads a file of strings; one that can't be read is kept aside, never overwritten. */
  read(name) {
    const file = path.join(this.dir, name);
    try {
      const o = JSON.parse(fs.readFileSync(file, 'utf8'));
      return Object.fromEntries(Object.entries(o || {}).filter(([, v]) => typeof v === 'string'));
    } catch (e) {
      if (e.code === 'ENOENT') return {};
      const why = e instanceof SyntaxError ? 'it is damaged' : e.message; // The error's own words can hold a piece of a key.
      this.broken = why;
      const aside = path.join(this.dir, name.replace('.json', `-unreadable-${Date.now()}.json`));
      try {
        fs.renameSync(file, aside);
      } catch {}
      this.log(`vault: ${name} couldn't be read (${why}); kept as ${path.basename(aside)}`);
      return {};
    }
  }

  async open() {
    const by = this.safe ? this.protection() : '';
    if (by && (await this.safe.isAsyncEncryptionAvailable().catch(() => false))) this.protects = by;
    const late = [];
    for (const [name, sealed] of [...this.sealed]) {
      if (this.values.has(name)) continue; // Entered again meanwhile, or in the plain file: newer.
      if (!this.protects) {
        this.locked.set(name, "the system's keyring isn't there");
        continue;
      }
      try {
        const { result } = await this.safe.decryptStringAsync(Buffer.from(sealed, 'base64'));
        if (this.values.has(name) || !this.sealed.has(name)) continue;
        this.values.set(name, result);
        if (this.locked.delete(name)) late.push(name);
      } catch (e) {
        this.locked.set(name, e.message);
        this.log(`vault: ${name} can't be decrypted now (${e.message}); it stays in ${SEALED}`);
      }
    }
    if (late.length) this.onOpened(late);
  }

  /** Tries again what couldn't be opened (after a login, when you ask). Resolves to what is still locked. */
  async retry() {
    if (this.locked.size) await withTimeout(this.open(), this.openMs, 'no answer').catch((e) => this.log(`vault: ${e.message}`));
    return [...this.locked.keys()];
  }

  /** How keys are kept, for the settings. */
  how() {
    const say = this.protects ? `Your keys are encrypted by ${this.protects}, for your user only.` : `Your keys are in a file only your user can read${process.platform === 'linux' ? ' (this desktop has no keyring the app can use)' : ''}.`;
    return { protected: !!this.protects, say, locked: [...this.locked].map(([name, why]) => ({ name, why })) };
  }

  get(name) {
    return this.values.has(name) ? this.values.get(name) : null;
  }

  set(name, value) {
    if (value === null || value === undefined || value === '') return this.remove(name);
    this.values.set(name, String(value));
    this.locked.delete(name);
    this.sealed.delete(name); // The old value; the file keeps it until the new one is written.
    this.queue(`${name} not saved`);
  }

  remove(name) {
    this.values.delete(name);
    this.sealed.delete(name);
    this.locked.delete(name);
    this.queue(`${name} not removed`);
  }

  names() {
    return [...this.values.keys()];
  }

  clear() {
    for (const m of [this.values, this.sealed, this.locked]) m.clear();
    this.queue('not cleared');
  }

  queue(what) {
    this.writes = this.writes
      .then(() => this.save())
      .then(() => (this.failure = null))
      .catch((e) => {
        this.log(`vault: ${what} (${e.message})`);
        this.failure = e;
      });
  }

  async flush() {
    await this.writes;
    const failure = this.failure;
    this.failure = null;
    if (failure) throw new Error('The key could not be saved: ' + failure.message);
  }

  async save() {
    const plain = {};
    const values = new Map(this.values);
    for (const [name, value] of values) {
      if (this.sealed.has(name)) continue; // Unchanged.
      let sealed = null;
      if (this.protects)
        try {
          const b = await withTimeout(this.safe.encryptStringAsync(value), this.openMs, 'no answer');
          const back = await withTimeout(this.safe.decryptStringAsync(b), this.openMs, 'no answer');
          if (back.result !== value) throw new Error('it came back different');
          sealed = b.toString('base64');
        } catch (e) {
          // Said, and kept all the same: in the file only your user can read.
          this.log(`vault: ${name} couldn't be encrypted (${e.message}); it's kept in ${PLAIN}`);
        }
      if (this.values.get(name) !== value) continue; // Changed meanwhile: its own save follows.
      if (sealed) this.sealed.set(name, sealed);
      else plain[name] = value;
    }
    const sealed = Object.fromEntries(this.sealed);
    // First both, then the plain one without what is encrypted now: a crash in between loses nothing.
    const had = this.exists(PLAIN);
    if (Object.keys(plain).length) this.write(PLAIN, plain);
    if (this.exists(SEALED) || this.sealed.size) this.write(SEALED, sealed);
    if (had && !Object.keys(plain).length) fs.rmSync(path.join(this.dir, PLAIN), { force: true });
  }

  exists(name) {
    return fs.existsSync(path.join(this.dir, name));
  }

  write(name, o) {
    fs.mkdirSync(this.dir, { recursive: true });
    const file = path.join(this.dir, name), tmp = file + '.tmp';
    const fd = fs.openSync(tmp, 'w', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(o));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  }
}

module.exports = { SealedVault, PLAIN, SEALED, OPEN_MS };
