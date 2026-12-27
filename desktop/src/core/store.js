'use strict';
// Settings and secrets. Settings use the Android app's SharedPreferences keys and defaults, so the
// two apps read alike; secrets (API keys, the link's key) live in a vault, which on the
// Mac is encrypted with a key kept in the macOS Keychain (src/main/secrets.js).

const fs = require('fs');
const path = require('path');

/** Settings in memory (tests), with the SharedPreferences-like API every core module uses. */
class MemoryPrefs {
  constructor(values = {}) {
    this.values = { ...values };
    this.listeners = new Set();
  }

  get(key, fallback) {
    return Object.prototype.hasOwnProperty.call(this.values, key) ? this.values[key] : fallback;
  }

  has(key) {
    return Object.prototype.hasOwnProperty.call(this.values, key);
  }

  set(key, value) {
    if (value === undefined || value === null) return this.remove(key);
    this.values[key] = value;
    this.save();
    for (const l of this.listeners) l(key, value);
  }

  remove(key) {
    delete this.values[key];
    this.save();
    for (const l of this.listeners) l(key, undefined);
  }

  all() {
    return { ...this.values };
  }

  /** Called with (key, value) after each change. Returns a function that unsubscribes. */
  onChange(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  save() {}
}

/** Whole or not at all, also when the power goes: on the disk first, then in its place. */
function write(file, text) {
  const tmp = file + '.' + process.pid + '.tmp';
  try {
    const fd = fs.openSync(tmp, 'w', 0o600);
    try {
      fs.writeFileSync(fd, text);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch (ex) {
    fs.rmSync(tmp, { force: true });
    throw ex;
  }
}

/** A JSON object out of a file; null without one; throws when it can't be read. */
function read(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (ex) {
    if (ex.code === 'ENOENT') return null;
    throw ex;
  }
  const v = JSON.parse(text);
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not settings');
  return v;
}

/**
 * Settings in a JSON file, written atomically on each change. A file that can't be read is kept aside
 * (broken: { why, aside, from }), and the settings of the last start that could read them are used
 * (from: when that was, 0 when there are none).
 */
class FilePrefs extends MemoryPrefs {
  constructor(file) {
    const last = file + '.last';
    let values = null, broken = null;
    try {
      values = read(file);
      if (values) write(last, JSON.stringify(values, null, 2));
      else if (fs.existsSync(last)) throw new Error('the file is missing');
    } catch (ex) {
      if (!values) {
        const aside = `${file}.broken-${Date.now()}`;
        broken = { why: ex.message, aside, from: 0 };
        try {
          fs.renameSync(file, aside);
        } catch {
          broken.aside = '';
        }
        try {
          values = read(last);
          if (values) broken.from = fs.statSync(last).mtimeMs;
        } catch {
          /* Neither can be read: defaults. */
        }
      }
    }
    super(values || {});
    this.file = file;
    this.broken = broken;
    if (broken && values)
      try {
        this.save(); // The next start finds them, whether or not something is changed.
      } catch {
        /* The last ones are still there. */
      }
  }

  save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    write(this.file, JSON.stringify(this.values, null, 2));
  }
}

/** Secrets in memory (tests). get() returns null when there's none. */
class MemoryVault {
  constructor(values = {}) {
    this.values = { ...values };
  }

  get(name) {
    return Object.prototype.hasOwnProperty.call(this.values, name) ? this.values[name] : null;
  }

  set(name, value) {
    if (value === null || value === undefined || value === '') delete this.values[name];
    else this.values[name] = value;
  }

  remove(name) {
    delete this.values[name];
  }

  names() {
    return Object.keys(this.values);
  }
}

module.exports = { MemoryPrefs, FilePrefs, MemoryVault, write };
