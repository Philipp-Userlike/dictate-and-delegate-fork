'use strict';
// Private PCM archives. Expiry is enforced before every access and on app launch.

const fs = require('fs');
const path = require('path');
const { tr } = require('./util');

/** Nine hours. On a full disk less: never more than half of what is free. */
const MAX_BYTES = 1000 * 1024 * 1024;
const WEEK = 7 * 24 * 60 * 60 * 1000;

class AudioArchive {
  /** dir: the recordings folder; prefs: settings ("retainAudio", default on); clock for tests. */
  constructor({ dir, prefs, clock = () => Date.now(), free = freeOn }) {
    this.dir = dir;
    this.prefs = prefs;
    this.clock = clock;
    this.free = free;
    fs.mkdirSync(dir, { recursive: true });
  }

  keep() {
    return !this.prefs || this.prefs.get('retainAudio', true) !== false;
  }

  path(id) {
    if (!/^[A-Za-z0-9-]{1,80}$/.test(String(id))) throw new Error(tr('Invalid recording ID'));
    return path.join(this.dir, id + '.pcm');
  }

  /** The recording's PCM file, or null. */
  get(id) {
    this.prune();
    const file = this.path(id);
    return isFile(file) ? file : null;
  }

  most() {
    let kept = 0;
    for (const name of list(this.dir))
      try {
        kept += fs.statSync(path.join(this.dir, name)).size;
      } catch {
        /* Gone meanwhile. */
      }
    return Math.min(MAX_BYTES, kept + this.free(this.dir) / 2);
  }

  /** Keeps a copy of a recording (unless switched off). False: there isn't room for it. */
  retain(id, source) {
    this.prune();
    if (!this.keep()) return true;
    if (fs.statSync(source).size > this.most()) return false;
    const target = this.path(id);
    if (!fs.existsSync(target)) {
      const temporary = path.join(this.dir, id + '.tmp');
      fs.copyFileSync(source, temporary);
      this.now(temporary); // The copy may have the file's old date; the week counts from now, as on Android.
      fs.renameSync(temporary, target);
    }
    this.prune();
    return true;
  }

  /** More of the same recording: behind what is kept of it (alone, when that expired already). False: there isn't room. */
  append(id, more) {
    const target = this.path(id);
    if (!fs.existsSync(target)) return this.retain(id, more);
    const size = fs.statSync(more).size, before = fs.statSync(target).size;
    if (size > this.most() || before + size > MAX_BYTES) return false;
    const from = fs.openSync(more, 'r'), to = fs.openSync(target, 'a');
    try {
      const b = Buffer.alloc(1 << 20);
      for (let n; (n = fs.readSync(from, b, 0, b.length, null)) > 0; ) for (let at = 0; at < n; ) at += fs.writeSync(to, b, at, n - at);
    } catch (ex) {
      fs.ftruncateSync(to, before); // Half of it would shift what comes after.
      throw ex;
    } finally {
      fs.closeSync(from);
      fs.closeSync(to);
    }
    this.now(target);
    this.prune();
    return true;
  }

  now(file) {
    const now = new Date(this.clock());
    fs.utimesSync(file, now, now);
  }

  delete(id) {
    fs.rmSync(this.path(id), { force: true });
  }

  deleteAll() {
    for (const name of list(this.dir)) fs.rmSync(path.join(this.dir, name), { force: true, recursive: true });
  }

  prune() {
    const files = list(this.dir)
      .map((name) => {
        const file = path.join(this.dir, name);
        try {
          const st = fs.statSync(file);
          return { name, file, mtime: st.mtimeMs, size: st.size };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => a.mtime - b.mtime);
    let total = 0;
    const cutoff = this.clock() - WEEK;
    const keep = this.keep();
    const kept = [];
    for (const f of files) {
      if (!keep || f.mtime < cutoff || f.name.endsWith('.tmp')) fs.rmSync(f.file, { force: true });
      else {
        total += f.size;
        kept.push(f);
      }
    }
    // Over the cap: the oldest go first.
    for (const f of kept)
      if (total > MAX_BYTES) {
        fs.rmSync(f.file, { force: true });
        total -= f.size;
      }
  }
}

/** Bytes free on the disk; when that can't be told, there is room. */
function freeOn(dir) {
  try {
    const s = fs.statfsSync(dir);
    return s.bavail * s.bsize;
  } catch {
    return Infinity;
  }
}

function list(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

module.exports = { AudioArchive, MAX_BYTES, WEEK };
