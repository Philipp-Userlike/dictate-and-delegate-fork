'use strict';
// Port of Spending.java. What the recordings of a stretch of time cost with your own keys, added up
// from their notes. What a deleted recording cost stays in the sums (keep). Sums are exact decimals;
// what comes out are plain numbers, in dollars.

const decimal = require('./decimal');

const dec = (v) => decimal.parse(v === undefined || v === null ? '0' : String(v)) || decimal.of(0);
const minus = (d) => ({ u: -d.u, s: d.s });
const num = (d) => decimal.toNumber(d);
/** What an entry gives is a number out of a decimal: back to that one. */
const exact = (n) => decimal.strip(decimal.setScale(decimal.of(n), 12));
const plus = (a, b) => decimal.add(a, b);

/** Without what was paid with the cloud's credits, which aren't your money. */
const paid = (e) => plus(exact(e.cost()), minus(exact(e.cloudCost())));
/** Its model or a live service said nothing about the cost, and it isn't the cloud's. */
const byCloudOnly = (e, own) => e.byCloud() && num(own) === 0;

class Spending {
  constructor(days) {
    /** Paid to OpenRouter and Soniox; used from the credit at Vercel; from the credits at Anthropic. */
    this.paid = this.vercel = this.anthropic = decimal.of(0);
    /** The parts of paid and vercel that recordings deleted since had cost. */
    this.ofDeleted = this.vercelOfDeleted = decimal.of(0);
    this.deletedAbout = false;
    /** A part of paid is only estimated from list prices. */
    this.about = false;
    /** Some request didn't say what it cost. */
    this.unpriced = false;
    /** Recordings whose live text wasn't counted (before 2.0). */
    this.uncounted = 0;
    this.recordings = 0;
    this.seconds = 0;
    /** By day, the last one today. */
    this.paidByDay = new Array(days).fill(0);
    this.creditByDay = new Array(days).fill(0);
  }

  /** The real sum differs a little: say so. */
  approximate() {
    return this.about || this.unpriced || this.uncounted > 0;
  }

  /** dayStart(at): where a moment's day begins, in the computer's time zone. deleted: what keep() wrote. */
  static of(entries, deleted, from, to, days, now, dayStart) {
    const s = new Spending(days), today = dayStart(now), inTime = (at) => at >= from && at < to;
    for (const e of entries) {
      const own = paid(e), vercel = exact(e.vercelCost()), anthropic = exact(e.anthropicCost());
      s.day(dayStart(e.created()), today, own, plus(vercel, anthropic));
      if (!inTime(e.created())) continue;
      s.add(own, vercel, anthropic, e.approximate() && num(own) > 0, e.incompleteCost() && !e.liveUncounted() && !byCloudOnly(e, own));
      if (e.recordingId() !== e.id() || e.duration() <= 0) continue; // Another version of it, or a text without sound.
      s.seconds += e.duration();
      s.recordings++;
      if (e.liveUncounted() && !byCloudOnly(e, own)) s.uncounted++;
    }
    for (const [day, d] of Object.entries(deleted || {})) {
      const at = Number(day);
      if (!Number.isFinite(at) || !d || typeof d !== 'object') continue;
      const own = dec(d.paid), vercel = dec(d.vercel), anthropic = dec(d.anthropic);
      s.day(dayStart(at), today, own, plus(vercel, anthropic));
      if (!inTime(at)) continue;
      s.add(own, vercel, anthropic, d.about === true, d.unpriced === true);
      s.ofDeleted = plus(s.ofDeleted, own);
      s.vercelOfDeleted = plus(s.vercelOfDeleted, vercel);
      s.deletedAbout = s.deletedAbout || d.about === true;
    }
    for (const k of ['paid', 'vercel', 'anthropic', 'ofDeleted', 'vercelOfDeleted']) s[k] = num(s[k]);
    return s;
  }

  add(own, vercel, anthropic, estimated, incomplete) {
    this.paid = plus(this.paid, own);
    this.vercel = plus(this.vercel, vercel);
    this.anthropic = plus(this.anthropic, anthropic);
    this.about = this.about || estimated;
    this.unpriced = this.unpriced || incomplete;
  }

  day(day, today, own, credit) {
    const ago = Math.round((today - day) / 86_400_000); // A day can have 23 or 25 hours.
    const n = this.paidByDay.length;
    if (ago < 0 || ago >= n) return;
    this.paidByDay[n - 1 - ago] += num(own);
    this.creditByDay[n - 1 - ago] += num(credit);
  }

  /** A recording is deleted: what it cost stays, by the time it was made. Nothing else of it. Changes deleted. */
  static keep(deleted, e) {
    const own = paid(e), vercel = exact(e.vercelCost()), anthropic = exact(e.anthropicCost());
    if (!num(own) && !num(vercel) && !num(anthropic)) return deleted;
    const at = String(e.created()), d = deleted[at] && typeof deleted[at] === 'object' ? deleted[at] : {};
    deleted[at] = {
      paid: decimal.plain(plus(dec(d.paid), own)),
      vercel: decimal.plain(plus(dec(d.vercel), vercel)),
      anthropic: decimal.plain(plus(dec(d.anthropic), anthropic)),
      about: d.about === true || (e.approximate() && num(own) > 0),
      unpriced: d.unpriced === true || e.incompleteCost(),
    };
    return deleted;
  }
}

/**
 * What one recording cost, or the messages of a call: own: paid with your own keys, cloud: with the
 * cloud's credits (as dollars), credit: from credit elsewhere (Vercel, Anthropic). about: a part is
 * estimated or, unreported, nobody said what it cost. missing: an earlier version didn't count all
 * of it, so it was more.
 */
class Price {
  static of(entries) {
    let own = decimal.of(0), cloud = decimal.of(0), credit = decimal.of(0), about = false, unreported = false, missing = false;
    for (const e of entries) {
      own = plus(own, paid(e));
      cloud = plus(cloud, exact(e.cloudCost()));
      credit = plus(plus(credit, exact(e.vercelCost())), exact(e.anthropicCost()));
      about = about || e.approximate();
      unreported = unreported || (e.incompleteCost() && !e.liveUncounted());
      missing = missing || e.liveUncounted();
    }
    return Object.assign(new Price(), { own: num(own), cloud: num(cloud), credit: num(credit), about: about || unreported, unreported, missing });
  }

  nothing() {
    return !this.own && !this.cloud && !this.credit;
  }
}

module.exports = { Spending, Price };
