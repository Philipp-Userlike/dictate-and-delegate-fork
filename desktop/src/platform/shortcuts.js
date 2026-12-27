'use strict';
// Global shortcuts through Electron, the same on each system; what may be set and what is said
// when it can't be differs (mac.js, windows.js, linux.js).

class Shortcuts {
  /** problem(accelerator): '' or why it can't be one; taken(accelerator): the sentence when the system refuses. */
  constructor({ globalShortcut, log, problem, taken, defaults, unavailable = () => '' }) {
    Object.assign(this, { globalShortcut, log, problem, taken, defaults, unavailable });
    this.set = new Map(); // name → { accelerator, onPress }
    this.off = false;
  }

  check(accelerator) {
    return this.problem(accelerator);
  }

  register(name, accelerator, onPress) {
    this.unregister(name);
    if (!accelerator) return { ok: true, error: '' };
    const why = this.unavailable() || this.problem(accelerator);
    if (why) return { ok: false, error: why };
    if ([...this.set.values()].some((s) => s.accelerator.toLowerCase() === accelerator.toLowerCase())) return { ok: false, error: 'You already use this one for something else in the app.' };
    // Kept while the recorder listens: it takes effect when that ends.
    this.set.set(name, { accelerator, onPress });
    if (this.off || this.take(accelerator, onPress, name)) return { ok: true, error: '' };
    this.set.delete(name);
    return { ok: false, error: this.taken(accelerator) };
  }

  take(accelerator, onPress, name) {
    try {
      return this.globalShortcut.register(accelerator, onPress, name);
    } catch (e) {
      this.log(`shortcut ${accelerator}: ${e.message}`);
      return false;
    }
  }

  unregister(name) {
    const s = this.set.get(name);
    if (!s) return;
    this.set.delete(name);
    if (!this.off) this.globalShortcut.unregister(s.accelerator);
  }

  unregisterAll() {
    for (const name of [...this.set.keys()]) this.unregister(name);
  }

  /** While you record a new shortcut, the app's own don't fire. Returns the ones that didn't come back. */
  suspend(on) {
    if (on === this.off) return [];
    this.off = on;
    const lost = [];
    for (const [name, s] of this.set) {
      if (on) this.globalShortcut.unregister(s.accelerator);
      else if (!this.take(s.accelerator, s.onPress, name)) {
        this.set.delete(name);
        lost.push({ name, error: this.taken(s.accelerator) });
      }
    }
    return lost;
  }

  /** Only Linux needs it: see linux.js. */
  command() {
    return null;
  }
}

module.exports = { Shortcuts };
