'use strict';
// In-app updates: checks GitHub for a newer release at start (when the last check is over 20 hours
// old) and once a day while it runs, or when you press Check for updates; on Update it downloads the
// one for this system and chip, checks it (core/updates.js), hands the swap to a small script and
// quits; the script puts the new app in place once this one has quit and starts it. Settings, keys
// and notes stay where they are (the app's data folder isn't touched). If the swap didn't work, the
// app that starts again says so. Go back does the same with the version you had before.
//
// Nothing here imports Electron: main.js passes in fetch, exec, quitting, the notification and
// where the app is, so tests can drive all of it.

const EventEmitter = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');
const updates = require('../core/updates');
const { appName } = require('../core/util');

const LAST_CHECK = 'updateLastCheck';
const NOTIFIED = 'updateNotified';
/** The version this one replaced, and an update on its way: { version, log }. */
const REPLACED = 'updateReplaced';
const UNDERWAY = 'updateUnderway';
const DAY_MS = 24 * 3600_000;
const STALE_MS = 20 * 3600_000;

/** exec that never throws: {code, stdout, stderr}. */
function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) =>
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') }),
    );
  });
}

/** What a failed check says when you asked for it. */
const cap = (s) => s[0].toUpperCase() + s.slice(1);

function readable(error, who = 'GitHub') {
  if (error === 'rate-limited') return `${cap(who)} limits checks right now. Try again in an hour.`;
  if (error === 'offline') return `No connection to ${who}. Check your internet connection.`;
  if (error === 'unexpected answer') return `${cap(who)} sent something unexpected. Try again later.`;
  return `${cap(who)} answered with ${error}. Try again later.`;
}

class Updater extends EventEmitter {
  /**
   * prefs, log; version (this app's), arch ('arm64'|'x64'); appPath: the .app it runs from;
   * fetch, exec (cmd, args → {code, stdout, stderr}); notify(version): the macOS notification;
   * feed: the beta's own list instead of GitHub's releases, with its bundleId; quit(): quits the app; platform; tmp(): a fresh temp dir;
   * swap: how Windows and Linux put it in place (platform/updating.js); null on the Mac;
   * was: the version that ran here last (telemetry.json), from before this start overwrites it.
   */
  constructor({ prefs, log = () => {}, version, was = '', feed = '', bundleId = updates.BUNDLE_ID, arch = process.arch, appPath, fetch = (...a) => globalThis.fetch(...a), exec = run, notify = () => {}, quit = () => {}, platform = process.platform, swap = null, busy = () => false, now = () => Date.now(), tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dd-update-')), spawnScript }) {
    super();
    Object.assign(this, { prefs, log, version, feed, bundleId, arch, appPath, fetch, exec, notify, quit, platform, swap, busy, now, tmp });
    // 1.2.0 and older didn't write down which version they made way for: the first start after them does.
    if (was && was !== version && updates.newer(version, was)) prefs.set(REPLACED, was);
    this.kind = swap ? swap.kind : 'mac';
    this.spawnScript = spawnScript || ((file) => spawn('/bin/sh', [file], { detached: true, stdio: 'ignore' }).unref());
    this.s = { checking: false, available: null, downloading: null, installing: false, error: '', upToDate: false, lastCheck: Number(prefs.get(LAST_CHECK, 0)) || 0 };
    this.timer = null;
  }

  /** What the window shows. */
  state() {
    const a = this.s.available;
    return {
      current: this.version,
      checking: this.s.checking,
      available: a && { version: a.version, notes: updates.summary(a.notes), url: a.url },
      downloading: this.s.downloading,
      installing: this.s.installing,
      waits: !!this.s.waits,
      error: this.s.error,
      upToDate: this.s.upToDate,
      lastCheck: this.s.lastCheck,
      previous: this.previous() ? { version: this.previous() } : null,
    };
  }

  /** The version Go back brings: the one this one replaced, '' when there is none. */
  previous() {
    if (this.feed) return '';
    const v = this.prefs.get(REPLACED, '');
    return v && updates.newer(this.version, v) ? v : '';
  }

  /** An update that was on its way when the app quit: this start says when it didn't get through. */
  arrived() {
    const was = this.prefs.get(UNDERWAY, null);
    if (!was) return;
    this.prefs.set(UNDERWAY, null);
    if (was.version === this.version) return this.log(`update: ${this.version} is in place`);
    let why = '';
    try {
      why = fs.readFileSync(was.log, 'utf8').trim().split('\n').pop();
    } catch {
      /* The script didn't get as far as saying something. */
    }
    this.s.error = `${was.version} wasn't installed${why ? ` (${why})` : ''}. You still have ${this.version}.`;
    this.log('update: ' + this.s.error);
    this.changed();
  }

  changed() {
    this.emit('change', this.state());
  }

  /** At start: a check when the last one is over 20 h old, then one a day. */
  start() {
    this.arrived();
    if (this.now() - this.s.lastCheck > STALE_MS) this.check({ manual: false }).catch(() => {});
    this.timer = setInterval(() => this.check({ manual: false }).catch(() => {}), DAY_MS);
    if (this.timer.unref) this.timer.unref();
    return this;
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * Looks for a newer release. An automatic check fails quietly (only the log says why) and
   * announces a new version once with a notification; a manual one says what went wrong.
   */
  async check({ manual = true } = {}) {
    if (this.s.checking) return this.state();
    this.s.checking = true;
    this.s.error = '';
    this.changed();
    try {
      const r = this.feed ? await updates.fetchFeed(this.fetch, { url: this.feed, arch: this.arch, current: this.version }) : await updates.fetchReleases(this.fetch, { version: this.version });
      if (r.error) {
        this.log(`update: check failed (${r.error})`);
        if (manual) this.s.error = readable(r.error, this.feed ? 'the update server' : 'GitHub');
        return this.state();
      }
      this.s.lastCheck = this.now();
      this.prefs.set(LAST_CHECK, this.s.lastCheck);
      const found = this.feed ? r.found : updates.pick(r.releases, { arch: this.arch, kind: this.kind, current: this.version });
      this.s.available = found;
      this.s.upToDate = !found;
      if (found) {
        this.log(`update: ${found.version} available (this is ${this.version})`);
        if (!manual && this.prefs.get(NOTIFIED, '') !== found.version) {
          this.prefs.set(NOTIFIED, found.version);
          try {
            this.notify(found.version);
          } catch {}
        }
      }
      return this.state();
    } finally {
      this.s.checking = false;
      this.changed();
    }
  }

  /** Downloads into a buffer with progress (received, total bytes). */
  async download(url, total) {
    const res = await this.fetch(url, { headers: { 'User-Agent': updates.agent(this.version) }, redirect: 'follow' });
    if (!res.ok) throw new Error(`The download failed (HTTP ${res.status}).`);
    const size = Number(res.headers && res.headers.get && res.headers.get('content-length')) || total || 0;
    if (!res.body || !res.body.getReader) {
      const b = Buffer.from(await res.arrayBuffer());
      this.s.downloading = { received: b.length, total: size || b.length };
      this.changed();
      return b;
    }
    const reader = res.body.getReader();
    const parts = [];
    let received = 0, shown = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(Buffer.from(value));
      received += value.length;
      // Every 2 % or so: enough for the bar.
      if (!size || received - shown >= size / 50) {
        shown = received;
        this.s.downloading = { received, total: size };
        this.changed();
      }
    }
    this.s.downloading = { received, total: size || received };
    this.changed();
    return Buffer.concat(parts);
  }

  /**
   * Update: download, check and unpack the new version, then hand the swap to the install script
   * and quit. Throws a readable error; nothing is replaced until every check passed.
   */
  async install() {
    if (!this.s.available) throw new Error('No update to install. Check for updates first.');
    return this.put(this.s.available);
  }

  /** Go back: the version you had before this one, downloaded and checked like an update. */
  async goBack() {
    const v = this.previous();
    if (!v) throw new Error('There is no version to go back to.');
    this.s.error = '';
    const r = await updates.fetchReleases(this.fetch, { version: this.version });
    const found = r.error ? null : updates.pick(r.releases, { arch: this.arch, kind: this.kind, exact: v });
    if (!found) {
      this.s.error = r.error ? readable(r.error) : `GitHub no longer has version ${v}.`;
      this.changed();
      throw new Error(this.s.error);
    }
    return this.put(found);
  }

  async put(a) {
    if (this.s.downloading || this.s.installing) throw new Error('The update is already on its way.');
    this.s.error = '';
    this.s.downloading = { received: 0, total: a.zip.size };
    this.changed();
    let dir = '';
    try {
      const appPath = this.swap ? this.swap.target : this.appPath;
      const parent = path.dirname(appPath);
      try {
        if (!this.swap || this.swap.replaces) fs.accessSync(parent, fs.constants.W_OK);
      } catch {
        throw new Error(`${appName()} can't replace itself in ${parent}. Move it to ${this.platform === 'darwin' ? 'Applications' : 'a folder of your own'}, then update.`);
      }
      // The checksum first: without one the download isn't installed.
      let sums = '';
      if (a.sums) {
        const r = await this.fetch(a.sums, { headers: { 'User-Agent': updates.agent(this.version) } });
        if (r.ok) sums = await r.text();
      }
      if (this.swap) {
        // Nothing on the download itself says who made it, so the list of checksums has to.
        const r = a.sig ? await this.fetch(a.sig, { headers: { 'User-Agent': updates.agent(this.version) } }) : null;
        if (!sums || !r || !r.ok || !updates.signed(sums, await r.text(), this.swap.key)) throw new Error("The release isn't signed with this app's key; it wasn't installed.");
      }
      const want = updates.expectedSha(sums, a.zip.name, this.swap ? '' : a.zip.digest);
      if (!want) throw new Error('The release has no checksum for this download; the update wasn\'t installed.');
      const zip = await this.download(a.zip.url, a.zip.size);
      const got = updates.sha256(zip);
      if (got !== want) throw new Error('The download is damaged (its checksum doesn\'t match); the update wasn\'t installed. Try again.');
      dir = this.tmp();
      const file = path.join(dir, a.zip.name);
      fs.writeFileSync(file, zip);
      if (this.swap) {
        this.log(`update: ${a.version} downloaded and checked (SHA-256, signature)`);
        await this.calm(a); // A deb or rpm is put in place right here.
        const go = await this.swap.prepare({ file, dir, version: a.version, exec: this.exec, log: path.join(dir, 'install.log') });
        await this.calm(a);
        return this.leave(a, dir, go);
      }
      const unpacked = path.join(dir, 'app');
      fs.mkdirSync(unpacked);
      const x = await this.exec('ditto', ['-x', '-k', file, unpacked]);
      if (x.code !== 0) throw new Error('The download couldn\'t be unpacked; the update wasn\'t installed.');
      const name = fs.readdirSync(unpacked).find((n) => n.endsWith('.app'));
      if (!name) throw new Error('The download holds no app; the update wasn\'t installed.');
      const newApp = path.join(unpacked, name);
      const leaf = await updates.runningLeaf(appPath, this.exec);
      await updates.verifyApp(newApp, { exec: this.exec, version: a.version, leaf, bundleId: this.bundleId });
      this.log(`update: ${a.version} downloaded and checked (SHA-256, signature ${leaf.slice(0, 8)}…, bundle, version)`);
      if (this.platform !== 'darwin') throw new Error('Installing an update works on macOS only.');
      const script = path.join(dir, 'install.sh');
      fs.writeFileSync(script, updates.installScript({ pid: process.pid, oldApp: appPath, newApp, log: path.join(dir, 'install.log') }), { mode: 0o700 });
      await this.calm(a);
      return this.leave(a, dir, () => this.spawnScript(script));
    } catch (e) {
      this.s.downloading = null;
      this.s.installing = false;
      this.s.error = e.message;
      this.log(`update: not installed (${e.message})`);
      if (dir && !this.s.installing) fs.rmSync(dir, { recursive: true, force: true });
      this.changed();
      throw e;
    }
  }

  /** Never in the middle of something: a recording that began meanwhile ends first, and what it said is written down. */
  async calm(a) {
    if (!this.busy()) return;
    this.log(`update: ${a.version} waits for the recording to end`);
    this.s.waits = true;
    this.changed();
    while (this.busy()) await new Promise((go) => setTimeout(go, 200));
    this.s.waits = false;
  }

  /** go() starts what puts the new version in place; it waits for this app to quit. */
  leave(a, dir, go) {
    go();
    this.prefs.set(UNDERWAY, { version: a.version, log: path.join(dir, 'install.log') });
    if (updates.newer(a.version, this.version)) this.prefs.set(REPLACED, this.version);
    this.s.installing = true;
    this.s.downloading = null;
    this.changed();
    this.log(`update: installing ${a.version}; quitting so it can replace the app`);
    setTimeout(() => this.quit(), 300);
    return this.state();
  }
}

/** The .app a running Electron app is in (…/X.app/Contents/MacOS/X → …/X.app). */
function appPathOf(exe) {
  return path.resolve(exe, '..', '..', '..');
}

module.exports = { Updater, appPathOf, run, readable, LAST_CHECK, NOTIFIED, REPLACED, UNDERWAY };
