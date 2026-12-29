'use strict';
// Port of Takeover.java. Which live service writes in a recording: the chosen one, or, when that one
// doesn't work, its backup. A refused one is out until fresh(); when a connection just keeps failing,
// the two take turns until one works.

const { HELD } = require('./speech-line');

/** After this many failed tries in a row the other one is tried. */
const TRIES = 3;
/** Refusals that are about the key or its account: whatever runs with the same key is refused, too. */
const OF_THE_KEY = new Set(['key_refused', 'key_limit', 'service_no_credit', 'no_key', HELD]);

class Takeover {
  /** services(translating): the chosen one and, if there is one, its backup, as set right now; translating(): whether this recording is being translated; key(service): what it runs with. */
  constructor(services, translating, key) {
    Object.assign(this, { services, translating, key });
    this.refused = new Set();
    /** For each service, why it was last given up: service → { code, detail }. */
    this.whys = new Map();
    this.fresh();
  }

  /** The chosen one is tried first again. The settings are read only here: a change counts from the next start, resume or new network on. */
  fresh() {
    this.plain = this.services(false);
    this.translated = this.services(true);
    this.refused.clear();
    this.whys.clear();
    this.other = false;
    this.first = '';
    /** The one asked last. */
    this.now = '';
  }

  both() {
    const all = this.translating() ? this.translated : this.plain;
    if (all[0] !== this.first) {
      this.first = all[0];
      this.other = false;
    }
    return all;
  }

  /** The service for the next connection. */
  next() {
    return (this.now = this.pick(this.both()));
  }

  pick(all) {
    const can = all.filter((s) => !this.refused.has(s));
    return (this.other && can[1]) || can[0] || all[0];
  }

  /** A connection failed; true: another service gets the next one. final: this one said no for good; tries: failed in a row. */
  instead(code, detail, final, tries) {
    const all = this.both(),
      left = this.writes();
    const sameKey = (s) => this.key(s) === this.key(left);
    if (final) {
      this.whys.set(left, { code, detail });
      this.refused.add(left);
      if (OF_THE_KEY.has(code)) all.filter(sameKey).forEach((s) => this.refused.add(s));
      if (all.every((s) => this.refused.has(s))) return false;
    } else {
      // OpenRouter sets credit aside for each live connection and frees it only after a while: a service with another key doesn't wait for that, one with the same key would be refused, too.
      if (code === HELD ? all.every(sameKey) : tries < TRIES) return false;
      if (!all.includes(left)) return true; // Translating was switched on or off meanwhile: the others didn't fail.
      this.other = !this.other;
    }
    if (this.pick(all) === left) return false;
    this.whys.set(left, { code, detail });
    return true;
  }

  /** The one asked last. */
  writes() {
    return this.now || this.both()[0];
  }

  /** Another one than the chosen one writes: { chosen, now, code, detail }, else null. */
  standIn() {
    const [chosen] = this.both(),
      why = this.whys.get(chosen);
    return why && this.now !== chosen ? { chosen, now: this.now, ...why } : null;
  }

  /** What each one that refused said: [{ service, code, detail }]. */
  refusals() {
    return this.both()
      .filter((s) => this.refused.has(s) && this.whys.has(s))
      .map((service) => ({ service, ...this.whys.get(service) }));
  }
}

module.exports = { Takeover, TRIES };
