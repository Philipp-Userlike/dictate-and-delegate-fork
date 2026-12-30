'use strict';
// How costs are said: a recording's in the history, the month's card and its page (Android's
// MonthCard and usage page). The sums are spending.js's. Dollars with your own keys; credits for
// what went through the cloud; and apart from both, what came out of credit you have elsewhere.

const { tr } = require('./util');
const { credits: creditWords } = require('./money');
const { Spending, Price } = require('./spending');
const talkAccess = require('./talk-access');
const { MODEL: SONIOX_FILE } = require('./soniox-file');

const DAYS = 14, DAY = 86_400_000, FRESH_MS = 60_000;
/** What a service said last, and when: shown at once, and still there when it can't be asked. */
const VERCEL = 'vercelCreditLeft', VERCEL_AT = 'vercelCreditAt', VERCEL_FAILED = 'vercelCreditFailed', USED = 'cloudUsed', USED_AT = 'cloudUsedAt', USED_BY = 'cloudUsedBy';
/** Behind an amount in the history: it was more, but how much isn't known. */
const MISSING = '+ ?';

const cloudOn = (ctx) => !!ctx.cloud && ctx.cloud.on();
const dollars = (v, decimals) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(Number(v) || 0);
/** 1,000 credits are one dollar of what the services cost. */
const credits = (v) => creditWords((Number(v) || 0) * 1000);
const tiny = (v) => Math.abs(v) < 0.0001;

/** To the last cent fraction that isn't zero, up to six decimals ("$0.000015"). */
function exact(v) {
  const s = (Number(v) || 0).toFixed(6).replace(/0+$/, '');
  return dollars(v, Math.max(4, Math.min(6, s.length - s.indexOf('.') - 1)));
}

const amount = (v) => dollars(v, Math.abs(v) >= 1 || !v ? 2 : 4);

/** An estimate, in cents; more decimals only for less than one. */
const about = (v) => (!v ? dollars(0, 2) : '≈' + dollars(v, tiny(v) ? 6 : v < 0.01 ? 4 : 2));

/** Seconds as "12 s", "7 min", "3 h 5 min". */
function duration(seconds) {
  if (seconds > 0 && seconds < 60) return tr('%1$d s', Math.round(seconds));
  const minutes = Math.round(seconds / 60);
  return minutes >= 60 ? tr('%1$d h %2$d min', Math.floor(minutes / 60), minutes % 60) : tr('%1$d min', minutes);
}

function dayStart(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** The first moment of this month, or of the one so many before. */
function monthStart(monthsAgo, now = Date.now()) {
  const d = new Date(now);
  d.setDate(1);
  d.setHours(0, 0, 0, 0);
  d.setMonth(d.getMonth() - monthsAgo);
  return d.getTime();
}

// ------------------------------------------------------------------ one recording

/** What was paid for it, "" when all of it came from credit. p: Price. */
function paidFor(ctx, p) {
  let own = '';
  if (p.own) {
    // Versions before 2.0 didn't note what went through the cloud: shown as credits as long as that is on.
    if (cloudOn(ctx) && p.missing) own = (p.about ? '≈' : '') + credits(p.own);
    else own = p.about ? about(p.own) : dollars(p.own, p.own >= 1 ? 2 : tiny(p.own) ? 6 : 4);
  }
  const cloud = p.cloud ? (p.about ? '≈' : '') + credits(p.cloud) : '';
  const all = own && cloud ? own + ' + ' + cloud : own + cloud;
  if (all) return p.missing ? all + ' ' + MISSING : all;
  if (p.credit > 0 && !p.missing && !p.unreported) return '';
  const zero = cloudOn(ctx) ? credits(0) : dollars(0, 2);
  return p.missing || p.unreported ? zero.replace(/\d+([.,]\d+)?/g, '?') : zero;
}

/** For its line in the history: { paid: "≈$0.02", credit: "≈$0.01" }, null for what costs nothing. */
function price(ctx, entries) {
  const p = Price.of(entries);
  if (!p.own && !p.cloud && !p.credit && !p.missing && !p.unreported && !entries.some((e) => e.duration() > 0)) return null;
  return { paid: paidFor(ctx, p), credit: p.credit > 0 ? about(p.credit) : '' };
}

/** A part of what one cost, in what it was paid with. */
const part = (ctx, e, v) => (e.cloudCost() > 0 || (cloudOn(ctx) && e.liveUncounted()) ? credits(v) : exact(v));

// ------------------------------------------------------------------ the month

/** What deleted recordings cost, by when they were made. */
const deletedCosts = (ctx) => ctx.history.deletedCosts();

const uncounted = (n) => (n === 1 ? tr('Without the live text of 1 recording from an earlier version') : tr('Without the live text of %1$d recordings from earlier versions', n));

function paid(s) {
  if (!s.approximate()) return amount(s.paid);
  return s.paid ? about(s.paid) : '≈' + amount(0);
}

const when = (at) => new Date(at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });

/** "Credit at Vercel (MAI): ≈$0.31 used, $3.38 left". */
function vercelLine(ctx, used) {
  const failed = ctx.prefs.get(VERCEL_FAILED, ''), left = ctx.prefs.get(VERCEL, ''), spent = about(used);
  if (left === '') return tr('Credit at Vercel (MAI): %1$s used', spent) + (failed ? '. ' + tr("What is left isn't known: %1$s", failed) : '');
  const l = tr('Credit at Vercel (MAI): %1$s used, %2$s left', spent, dollars(Number(left), 2));
  return failed ? l + ' ' + tr('(as of %1$s: %2$s)', when(ctx.prefs.get(VERCEL_AT, 0)), failed) : l;
}

function vercelLeft(ctx, left) {
  ctx.prefs.set(VERCEL, String(left));
  ctx.prefs.set(VERCEL_AT, Date.now());
  ctx.prefs.remove(VERCEL_FAILED);
}

/** Another key, or none: what the one before had left says nothing any more. */
function forgetVercel(ctx) {
  for (const k of [VERCEL, VERCEL_AT, VERCEL_FAILED]) ctx.prefs.remove(k);
}

const dayTitle = (ago) => new Date(dayStart(Date.now()) - ago * DAY + DAY / 2).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });

/**
 * The card: { paid, recorded, bars: [{ value, credit, title }] of the last 14 days, lines, wrong }.
 * entries: every recording; wrong: why they couldn't be read (a sum of a part would be wrong).
 */
function month(ctx, entries, wrong = '') {
  const now = Date.now(), s = Spending.of(entries, deletedCosts(ctx), monthStart(0), monthStart(-1), DAYS, now, dayStart);
  if (cloudOn(ctx)) return cloudMonth(ctx, s);
  const none = Array.from({ length: DAYS }, (_, i) => ({ value: 0, credit: 0, title: dayTitle(DAYS - 1 - i) }));
  if (wrong) return { paid: '', recorded: '', bars: none, lines: [], wrong };
  const lines = [];
  if (talkAccess.vercelKey(ctx) || s.vercel > 0) lines.push(vercelLine(ctx, s.vercel));
  if (s.anthropic > 0) lines.push(tr('Credit at Anthropic: %1$s used', about(s.anthropic)));
  if (s.uncounted > 0) lines.push(MISSING + '  ' + uncounted(s.uncounted));
  const bars = none.map((b, i) => {
    const value = s.paidByDay[i], credit = s.creditByDay[i];
    return { value, credit, title: b.title + ': ' + amount(value) + (credit ? ' + ' + about(credit) + ' ' + tr('from credit') : '') };
  });
  return { paid: paid(s), recorded: tr('%1$s recorded', duration(s.seconds)), bars, lines, wrong: '' };
}

const number = (n) => Math.floor(Number(n) || 0).toLocaleString('en-US');

function cloudMonth(ctx, s) {
  const { prefs, cloud } = ctx, known = prefs.get(USED_BY, '') === cloud.name() && Array.isArray(prefs.get(USED, null));
  const days = new Array(DAYS).fill(0), today = new Date();
  let used = 0;
  // The days are the server's, in UTC: one can be a day ahead of this computer.
  if (known)
    for (const d of prefs.get(USED)) {
      const day = new Date(d.day + 'T12:00:00'), n = Number(d.credits) || 0;
      if (day.getFullYear() === today.getFullYear() && day.getMonth() === today.getMonth()) used += n;
      const ago = Math.max(0, Math.round((dayStart(today.getTime()) - dayStart(day.getTime())) / DAY));
      if (ago < DAYS) days[DAYS - 1 - ago] += n;
    }
  const left = cloud.credits ? [tr('%1$s credits left', number(cloud.credits.left))] : [];
  return {
    paid: (known ? (used > 0 && used < 1 ? '<1' : number(used)) : asked.failed ? '–' : '…') + ' ' + tr('credits'),
    recorded: tr('%1$s recorded', duration(s.seconds)),
    bars: days.map((v, i) => ({ value: v, credit: 0, title: dayTitle(DAYS - 1 - i) + ': ' + tr('%1$s credits', number(v)) })),
    lines: asked.failed ? [...left, known ? tr('As of %1$s: %2$s', when(prefs.get(USED_AT, 0)), asked.failed) : asked.failed] : left,
    wrong: '',
  };
}

const asked = { now: false, failed: '' };

/** What only the service knows (the credit left at Vercel, the cloud's account), at most once a minute. Resolves to whether something is new. */
async function ask(ctx) {
  const cloud = cloudOn(ctx), key = cloud ? '' : talkAccess.vercelKey(ctx);
  if (asked.now || (cloud ? !ctx.cloud.signedIn() : !key)) return false;
  const age = Date.now() - ctx.prefs.get(cloud ? USED_AT : VERCEL_AT, 0);
  if (!asked.failed && age >= 0 && age < FRESH_MS) return false;
  asked.now = true;
  try {
    if (cloud) {
      const name = ctx.cloud.name();
      await ctx.cloud.account();
      const u = await ctx.cloud.usage(31);
      ctx.prefs.set(USED, (u.days || []).map((d) => ({ day: d.day, credits: d.credits })));
      ctx.prefs.set(USED_BY, name);
      ctx.prefs.set(USED_AT, Date.now());
    } else {
      const left = await talkAccess.vercelCredit(key);
      if (key === talkAccess.vercelKey(ctx)) vercelLeft(ctx, left);
    }
    asked.failed = '';
  } catch (ex) {
    asked.failed = ex.message;
    if (!cloud && key === talkAccess.vercelKey(ctx)) ctx.prefs.set(VERCEL_FAILED, ex.message);
  } finally {
    asked.now = false;
  }
  return true;
}

/**
 * One month's page: { paid, recorded, recordings, credit: [line], byModel: [{ name, value, share, credit }],
 * notes }. names: { speech(id), text(id), voice(id) } → what a model is called.
 */
function usage(ctx, entries, monthsAgo, names) {
  const from = monthStart(monthsAgo), to = monthStart(monthsAgo - 1), by = new Map();
  const spent = (name, about_, value, credit = false, seconds = 0) => {
    if (!value && !seconds) return;
    const m = by.get(name) || { name, seconds: 0, value: 0, about: false, credit };
    m.about = m.about || about_;
    m.value += value;
    m.seconds += seconds;
    by.set(name, m);
  };
  for (const e of entries) {
    if (e.created() < from || e.created() >= to) continue;
    let live = 0;
    for (const service of talkAccess.ALL) {
      const c = e.liveCost(service), mai = service === talkAccess.MAI;
      spent(tr('Live text · %1$s', talkAccess.title(service)) + (mai ? ' · ' + tr('credit at Vercel') : ''), true, c, mai);
      if (!mai) live += c;
    }
    if (e.cloudCost() > 0) {
      // Partly or all with the cloud's credits, which its parts don't tell apart: only what is yours.
      spent(names.speech(e.model()), false, Math.max(0, e.cost() - e.cloudCost() - live));
      continue;
    }
    // What was written down live never went to the model for recordings.
    if (e.speechCost() > 0 || (!e.json.chat && e.duration() > 0)) spent(names.speech(e.model()), false, e.speechCost(), false, e.duration());
    spent(names.speech(SONIOX_FILE), true, e.sonioxCost());
    spent(tr('Reading aloud') + ' · ' + names.voice(String(e.json.voiceModel || '')), Number(e.json.voiceApprox) > 0, e.voiceCost());
    spent(names.text(String(e.json.textModel || '')), false, e.textCost());
    spent(tr('Request check of earlier versions'), false, e.routeCost());
    spent('Jev', false, e.jevCost());
    spent(tr('Translating'), false, e.translateCost());
  }
  const s = Spending.of(entries, deletedCosts(ctx), from, to, 1, Date.now(), dayStart);
  spent(tr('Deleted recordings'), s.deletedAbout, s.ofDeleted);
  spent(tr('Deleted recordings') + ' · ' + tr('credit at Vercel'), true, s.vercelOfDeleted, true);
  const all = [...by.values()].sort((a, b) => b.value - a.value), most = all.length ? all[0].value : 0, credit = [];
  if ((!monthsAgo && talkAccess.vercelKey(ctx)) || s.vercel > 0) credit.push(monthsAgo ? tr('Credit at Vercel (MAI): %1$s used', about(s.vercel)) : vercelLine(ctx, s.vercel));
  if (s.anthropic > 0) credit.push(tr('Credit at Anthropic: %1$s used', about(s.anthropic)));
  return {
    paid: paid(s),
    recorded: duration(s.seconds),
    recordings: String(s.recordings),
    credit,
    byModel: all.map((m) => ({ name: m.name, value: (m.seconds > 0 ? duration(m.seconds) + ' · ' : '') + (m.about ? about(m.value) : amount(m.value)), share: most > 0 ? m.value / most : 0, credit: m.credit })),
    notes: [
      tr("Counted on this computer, from what OpenRouter reports for each request. The live services don't report it: that part (≈) is reckoned from their list prices of December 2026 and the time.") + ' ' + tr('A recording counts in the month it was started.'),
      s.unpriced ? tr('Some requests reported no cost, so the real total is a little higher.') : '',
      s.uncounted > 0 ? uncounted(s.uncounted) + '.' : '',
    ].filter(Boolean),
  };
}

/** What stands behind one recording's cost: { cost: [line], costNote, parts: [line] }. stepLine(step) → { line }. */
function behind(ctx, versions, names, stepLine) {
  const p = Price.of(versions), all = paidFor(ctx, p), vercel = versions.reduce((n, e) => n + e.vercelCost(), 0), anthropic = versions.reduce((n, e) => n + e.anthropicCost(), 0);
  const cost = [];
  if (all) cost.push(!p.unreported && !p.missing ? tr('Cost %1$s', all) : p.own || p.cloud ? tr('Cost %1$s', all) + (p.missing ? '' : ' ' + tr('so far')) : p.missing ? tr("Its cost isn't known") : tr('No cost was reported for it yet'));
  if (vercel > 0) cost.push(tr('%1$s of your credit at Vercel', about(vercel)));
  const parts = [];
  for (const e of versions) {
    const steps = Array.isArray(e.json.steps) ? e.json.steps.filter((s) => s && typeof s === 'object') : [], kinds = new Set(steps.map((s) => s.kind));
    for (const s of steps) parts.push(stepLine(s).line);
    for (const service of talkAccess.ALL)
      if (e.liveCost(service) > 0) parts.push(tr('Live text · %1$s', talkAccess.title(service)) + ' · ≈' + exact(e.liveCost(service)) + (service === talkAccess.MAI ? ' ' + tr('(credit at Vercel)') : ''));
    if (e.cloudLive() > 0) parts.push(tr('Live text · %1$s', tr('cloud')) + ' · ≈' + credits(e.cloudLive()));
    if ('parts' in e.json && !kinds.has('speech') && !kinds.has('jev')) {
      if (e.speechCost() > 0) parts.push(names.speech(e.model()) + ' · ' + part(ctx, e, e.speechCost()));
      if (e.sonioxCost() > 0) parts.push(names.speech(SONIOX_FILE) + ' · ≈' + exact(e.sonioxCost()));
      if (e.jevCost() > 0) parts.push('Jev · ' + part(ctx, e, e.jevCost()));
    }
    if (e.translateCost() > 0) parts.push(tr('Translating') + ' · ' + part(ctx, e, e.translateCost()));
    if (e.voiceCost() > 0 && !kinds.has('voice')) parts.push(tr('Reading aloud') + ' · ' + names.voice(String(e.json.voiceModel || '')) + ' · ' + (Number(e.json.voiceApprox) > 0 ? '≈' : '') + part(ctx, e, e.voiceCost()));
  }
  if (anthropic > 0) parts.push(tr('Built-in assistant: Anthropic credits ≈%1$s', exact(anthropic)));
  return { cost, costNote: p.missing ? tr("Earlier versions didn't count all of it: what the live text, translating and reading aloud cost is missing.") : '', parts };
}

module.exports = { price, month, ask, usage, behind, exact, amount, about, duration, monthStart, dayStart, vercelLeft, vercelLine, forgetVercel, DAYS };
