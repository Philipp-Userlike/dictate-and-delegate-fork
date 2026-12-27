'use strict';
// Note versions as JSON, by ID, recording ID and date. No automatic expiry. Android keeps them in
// SQLite; here each version is one JSON file (<dir>/<id>.json) holding exactly the entry's JSON, so
// an entry reads the same as on Android. Synchronous, like the Java (which runs on a worker).

const fs = require('fs');
const path = require('path');
const { tr } = require('./util');
const { write } = require('./store');
const { HistoryEntry } = require('./history-entry');
const { Spending } = require('./spending');

/** Setting: what deleted recordings cost. */
const DELETED = 'costsOfDeleted';

class HistoryStore {
  /** dir: where the notes live (created when missing); prefs: where what deleted recordings cost stays. */
  constructor(dir, { prefs = null } = {}) {
    this.dir = dir;
    this.prefs = prefs;
    /** File name → { ino, mtime, size, created, id, recordingId }: only the notes asked for are read whole. */
    this.known = new Map();
    /** Notes that are there and can't be read. onDamaged(files): told of each new one. */
    this.damaged = new Set();
    this.onDamaged = null;
    fs.mkdirSync(dir, { recursive: true });
  }

  file(id) {
    // IDs are UUIDs (or "legacy-v1"); anything else is encoded so it stays one file in dir.
    return path.join(this.dir, encodeURIComponent(String(id)).replace(/^\./, '%2E') + '.json');
  }

  save(entry) {
    const target = this.file(entry.id());
    try {
      write(target, JSON.stringify(entry.json));
    } catch (ex) {
      throw new Error(tr('Could not save transcript history.'), { cause: ex });
    }
  }

  get(id) {
    return this.read(this.file(id));
  }

  /** The entry's JSON (a plain object), or null: for code that keeps notes as plain objects. */
  load(id) {
    const e = this.get(id);
    return e ? e.json : null;
  }

  /** Saves a note kept as a plain object (HistoryEntry keys). */
  saveJson(json) {
    this.save(new HistoryEntry(json));
  }

  read(file) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (ex) {
      if (ex.code === 'ENOENT') return null;
      throw ex;
    }
    try {
      return new HistoryEntry(JSON.parse(text));
    } catch {
      // It stays where it is, and is said once.
      if (!this.damaged.has(file)) {
        this.damaged.add(file);
        if (this.onDamaged) this.onDamaged([...this.damaged]);
      }
      return null;
    }
  }

  /** What is there, newest first (created, then id, descending): { name, created, id, recordingId }. */
  index() {
    let names;
    try {
      names = fs.readdirSync(this.dir);
    } catch (ex) {
      if (ex.code === 'ENOENT') return [];
      throw ex;
    }
    const known = new Map();
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const file = path.join(this.dir, name),
        st = fs.statSync(file, { throwIfNoEntry: false });
      if (!st) continue;
      const k = this.known.get(name);
      if (k && k.ino === st.ino && k.mtime === st.mtimeMs && k.size === st.size) {
        known.set(name, k);
        continue;
      }
      const e = this.read(file);
      if (e) known.set(name, { name, ino: st.ino, mtime: st.mtimeMs, size: st.size, created: e.created(), id: e.id(), recordingId: e.recordingId() });
    }
    this.known = known;
    return [...known.values()].sort((a, b) => b.created - a.created || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  }

  entries(which = this.index()) {
    return which.map((k) => this.read(path.join(this.dir, k.name))).filter(Boolean);
  }

  list(limit, offset) {
    const from = Math.max(0, offset);
    return this.entries(this.index().slice(from, from + Math.max(1, limit)));
  }

  all() {
    return this.entries();
  }

  versions(recordingId) {
    return this.entries(this.index().filter((k) => k.recordingId === recordingId));
  }

  /** Marks the version you kept: preferred on it, off on the recording's other versions. */
  prefer(selected) {
    for (const entry of this.versions(selected.recordingId())) {
      entry.json.preferred = entry.id() === selected.id();
      this.save(entry);
    }
  }

  /** What it cost stays in the month's sum. */
  delete(id) {
    const entry = this.get(id);
    fs.rmSync(this.file(id), { force: true });
    if (!entry || !this.prefs) return;
    const deleted = this.deletedCosts();
    Spending.keep(deleted, entry);
    this.prefs.set(DELETED, deleted);
  }

  /** What deleted recordings cost, by when they were made (Spending.keep). */
  deletedCosts() {
    const d = this.prefs ? this.prefs.get(DELETED, {}) : {};
    return d && typeof d === 'object' && !Array.isArray(d) ? structuredClone(d) : {};
  }
}

module.exports = { HistoryStore, DELETED };
