'use strict';
// One session is also its durable upload checkpoint. Costs are what OpenRouter reported, in USD,
// kept in the JSON as decimal strings exactly as the Android app writes them ("knownCost":
// "0.00060"); the getters return Numbers.

const decimal = require('./decimal');
const { append } = require('./audio-files');
const { inCloud } = require('./money');

/** Live services paid from credit at Vercel, which gives some of it away: kept apart from what is paid. */
const ON_CREDIT = 'mai';

const str = (v, fallback = '') => (v === undefined || v === null ? fallback : String(v));
const int = (v) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.trunc(n) : 0;
};
/** A stored amount. One that can't be read must never keep a text from being saved or a page from opening: it counts as nothing. */
const dec = (v) => decimal.parse(str(v, '0')) || decimal.of(0);
const obj = (v) => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v : null);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

const minus = (d) => ({ u: -d.u, s: d.s });
/** A cost as handed in: prices times seconds and characters are floating point, so no more digits than mean something. */
const amount = (v) => (typeof v === 'number' ? decimal.strip(decimal.setScale(decimal.of(v), 12)) : decimal.of(v));

class HistoryEntry {
  /** json: the entry as stored (a plain object, edited in place). */
  constructor(json) {
    this.json = json;
  }

  static create(id, model, seconds, now = Date.now()) {
    return new HistoryEntry({
      id,
      created: now,
      model,
      duration: seconds,
      text: '',
      offset: 0,
      knownCost: '0',
      unpriced: 0,
      unconfirmed: 0,
      requests: 0,
      status: 'pending',
    });
  }

  id() {
    return str(this.json.id);
  }

  recordingId() {
    return str(this.json.recordingId, this.id());
  }

  created() {
    return int(this.json.created);
  }

  text() {
    return str(this.json.text);
  }

  /** What the model wrote, before instructions or your edits. */
  raw() {
    return str(this.json.raw, this.text());
  }

  model() {
    return str(this.json.model);
  }

  offset() {
    return int(this.json.offset);
  }

  duration() {
    const v = this.json.duration;
    const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
    return Number.isFinite(n) ? n : 0;
  }

  /** What was paid for it: what the services reported, and the live text at list price. Not what came out of credit elsewhere (vercelCost, anthropicCost). */
  cost() {
    return decimal.toNumber(this.all());
  }

  all() {
    let all = decimal.add(this.reported(), dec(this.json.cloudLive));
    const live = obj(this.json.live) || {};
    for (const service of Object.keys(live)) if (service !== ON_CREDIT) all = decimal.add(all, dec(live[service]));
    return all;
  }

  reported() {
    return dec(this.json.knownCost);
  }

  /** What a live service (TalkAccess's names) cost at list price; none of them reports it. */
  liveCost(service) {
    const live = obj(this.json.live);
    return live ? decimal.toNumber(dec(live[service])) : 0;
  }

  /** The live text through the cloud: its server takes credits for it by the same prices, but doesn't say how many for which recording. */
  cloudLive() {
    return decimal.toNumber(dec(this.json.cloudLive));
  }

  addLive(service, cost) {
    if (inCloud()) return this.addCost('cloudLive', cost);
    if (!obj(this.json.live)) this.json.live = {};
    this.json.live[service] = decimal.plain(decimal.add(dec(this.json.live[service]), amount(cost)));
  }

  /** Used from the credit at Vercel (MAI), about. */
  vercelCost() {
    return this.liveCost(ON_CREDIT);
  }

  /** The part of cost() that is only estimated from list prices. */
  approximate() {
    return this.cost() !== decimal.toNumber(this.reported()) || decimal.signum(dec(this.json.voiceApprox)) > 0;
  }

  /**
   * Its live text isn't in its cost: a transcript or call of an earlier version, or one of 5.5.0 (on
   * Android) through the cloud.
   */
  liveUncounted() {
    if (this.duration() <= 0) return false;
    if (!has(this.json, 'parts')) return this.oldLiveCall();
    if (this.json.liveCounted !== true) return true;
    return this.json.cloudCounted !== true && !has(this.json, 'live');
  }

  /** Earlier versions wrote what live words cost in a call only into its log. */
  oldLiveCall() {
    const log = has(this.json, 'call') && Array.isArray(this.json.handsFreeLog) ? this.json.handsFreeLog : [];
    return log.some((l) => String(l).includes('live text: first words'));
  }

  /** Every part of what it costs is counted from here on. */
  counted() {
    this.json.liveCounted = this.json.cloudCounted = true;
  }

  /** It went through the cloud. Versions before 5.5 didn't note that. */
  byCloud() {
    return this.cloudCost() > 0;
  }

  /** The part of cost() that was paid with credits of the cloud (as dollars; 1,000 credits are one). */
  cloudCost() {
    return decimal.toNumber(decimal.add(dec(this.json.cloudCost), dec(this.json.cloudLive)));
  }

  /** The part of cost() for writing down with Soniox what OpenRouter couldn't (soniox-file.js), at list price. */
  sonioxCost() {
    return decimal.toNumber(dec(this.json.sonioxCost));
  }

  /** The part of cost() for writing down sound that was recorded, not live, with OpenRouter. */
  speechCost() {
    let left = this.reported();
    for (const k of ['sonioxCost', 'textCost', 'routeCost', 'jevCost', 'voiceCost', 'translateCost']) left = decimal.add(left, minus(dec(this.json[k])));
    return decimal.toNumber(left);
  }

  /** The part of cost() for translating line by line. */
  translateCost() {
    return decimal.toNumber(dec(this.json.translateCost));
  }

  /** The part of cost() the text model charged; 0 for notes from before it was recorded. */
  textCost() {
    return decimal.toNumber(dec(this.json.textCost));
  }

  /** The part of cost the request check of versions 2.0 and 2.1 charged. */
  routeCost() {
    return decimal.toNumber(dec(this.json.routeCost));
  }

  /** The part of cost the voice charged for reading the assistant's replies (hands-free). */
  voiceCost() {
    return decimal.toNumber(dec(this.json.voiceCost));
  }

  /** The part of cost Jev charged. */
  jevCost() {
    return decimal.toNumber(dec(this.json.jevCost));
  }

  /**
   * What Refine through the user's own Anthropic key cost, at list price. Paid from Anthropic
   * credits, so never part of cost().
   */
  anthropicCost() {
    return decimal.toNumber(dec(this.json.anthropicCost));
  }

  /** Adds to a cost kept apart ("textCost", "jevCost") for Usage; null adds nothing. */
  addCost(key, cost) {
    if (cost !== null && cost !== undefined) this.json[key] = decimal.plain(decimal.add(dec(this.json[key]), amount(cost)));
  }

  /**
   * One step of the activity log: "speech", "jev", "refine" or "link" (older notes: "bb", "check",
   * "text", "simple", "smart", agent steps), the model, how long it took and what it cost (null
   * when unknown); detail is an error. The speech chunks of one recording add up to one step.
   * Returns the step (the stored object), e.g. to add Jev's "answer".
   */
  step(kind, model, ms, cost, detail) {
    if (!Array.isArray(this.json.steps)) this.json.steps = [];
    const steps = this.json.steps;
    const last = steps.length === 0 ? null : steps[steps.length - 1];
    const known = cost !== null && cost !== undefined;
    if (
      kind === 'speech' &&
      last &&
      str(last.kind) === 'speech' &&
      str(last.model) === model &&
      !('detail' in last)
    ) {
      last.ms = int(last.ms) + ms;
      if (!known || !('cost' in last)) delete last.cost;
      else last.cost = decimal.plain(decimal.add(decimal.of(last.cost), decimal.of(cost)));
      if (detail !== null && detail !== undefined) last.detail = detail;
      return last;
    }
    const s = { kind, model, ms };
    if (known) s.cost = decimal.plain(decimal.of(cost));
    if (detail !== null && detail !== undefined) s.detail = detail;
    steps.push(s);
    return s;
  }

  /** Some call's cost is unknown ("estimated": charged at an estimate by the former server). */
  incompleteCost() {
    return int(this.json.unpriced) > 0 || int(this.json.estimated) > 0 || int(this.json.unconfirmed) > 0 ||
      // Without sound (a text an assistant sent) nothing was asked.
      (int(this.json.requests) === 0 && this.duration() > 0 && this.json.liveCounted !== true);
  }

  beginRequest() {
    this.json.unconfirmed = int(this.json.unconfirmed) + 1;
  }

  /** result: what OpenRouter.transcribe returned, { text, cost }. */
  accept(result, offset) {
    this.json.text = append(this.text(), result.text);
    this.json.offset = offset;
    this.json.requests = int(this.json.requests) + 1;
    this.json.unconfirmed = Math.max(0, int(this.json.unconfirmed) - 1);
    this.charge(result.cost);
  }

  /** Adds what OpenRouter reported for a call on this note; null: it reported nothing. */
  charge(cost) {
    if (cost === null || cost === undefined) this.json.unpriced = int(this.json.unpriced) + 1;
    else {
      this.json.knownCost = decimal.plain(decimal.add(this.reported(), amount(cost)));
      if (inCloud()) this.addCost('cloudCost', cost);
    }
  }

  /** Something read aloud, at list price until OpenRouter says what it was (voiceIs). */
  chargeVoice(model, about) {
    this.charge(about);
    this.addCost('voiceCost', about);
    this.addCost('voiceApprox', about);
    this.json.voiceModel = model;
  }

  voiceIs(about, exact) {
    const more = decimal.toNumber(decimal.add(amount(exact), minus(amount(about))));
    this.charge(more);
    this.addCost('voiceCost', more);
    this.addCost('voiceApprox', -about);
  }

  costLabel() {
    return '$' + decimal.plain(decimal.strip(dec(this.json.knownCost))) + (this.incompleteCost() ? ' reported · incomplete' : ' actual');
  }
}

module.exports = { HistoryEntry, ON_CREDIT };
