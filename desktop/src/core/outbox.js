'use strict';
// Port of Outbox.java. What hasn't reached its assistant yet, and what went wrong on the way. The notes'
// own state (note-flow.js) says what's due: a note whose send failed is sent again by itself, further
// apart each time (delayMs), also after the app restarts, but only while it's fresh (AUTO_MS); after
// that it waits for the user, who gets a notification. The same request ID goes each time, so it never
// arrives twice.
//
// Failures (a note not sent, a call's message not sent, a recording not transcribed) are kept, and once
// messages go again they go as one report, with the network log around them, to whoever looks after it,
// so they can find out why. Send report does that at once.
//
// Each note and failure remembers its assistant: a queued note goes to the one it was meant for, also
// days later, and its failure is reported there. A failure that belongs to none (a recording) goes to
// the first assistant that is set up. One that can't be reached never holds up the other's notes.
//
// No JobScheduler here: a timer does the tries while the app runs; its start, the computer's waking up
// and the network's return start one at once (kick). "Send everything" keeps its own time (everything.js).
//
// Every function takes the app's ctx first (Java's Context); bound(ctx) is the same with ctx filled in.

const fs = require('fs');
const { appName } = require('./util');
const netLog = require('./net-log');
const flow = require('./note-flow');
const telemetry = require('./telemetry');
const assistants = require('./assistants');
const problems = require('./problems');
const { newId } = require('./link-client');
const { tr } = require('./util');

const link = () => require('./link');
const writer = () => require('./writer');

/** The failures kept for the next report, at most. */
const FAILURES_MAX = 20;
/** Network log lines in a report, at most, and how far before the first failure they start. */
const LOG_LINES = 80,
  LOG_BEFORE_MS = 2 * 60_000;
/** A failure that belongs to no assistant (a recording): it goes to the first that takes messages. */
const NONE = -1;
/** flush's force: every assistant's notes and reports now (Send report), or none (by their times). */
const ALL = -2,
  DUE = -1;
/** On a failure: it was written down to go as technical data too (not with a full disk). */
const DATA = 'asData';

const { delayMs } = flow;
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const owner = (f) => (has(f, 'assistant') ? Number(f.assistant) : NONE);

// ------------------------------------------------------------------ failures

/**
 * Keeps a failure for the next report: one entry per key (a request, or "recording:…"), with when it
 * first and last failed, how often and the last reason. At most FAILURES_MAX, oldest out.
 */
function addFailure(list, key, kind, what, why, assistant, now) {
  if (now === undefined) [assistant, now] = [NONE, assistant];
  const f = list.find((x) => x.key === key && !has(x, 'resolved'));
  if (f) {
    Object.assign(f, { last: now, count: (f.count || 1) + 1, why });
    return list;
  }
  list.push({ key, kind, what, why, first: now, last: now, count: 1, ...(assistant !== NONE ? { assistant } : {}) });
  while (list.length > FAILURES_MAX) list.shift();
  return list;
}

/** The failure with this key worked in the end, at now (the report says so). */
function resolve(list, key, now) {
  for (const f of list) if (f.key === key && !has(f, 'resolved')) f.resolved = now;
}

/** The failures an assistant is told about: its own, and, when it's the first that can get messages, those that belong to none. */
const forAssistant = (list, assistant, first) => list.filter((f) => owner(f) === assistant || (owner(f) === NONE && assistant === first));

const firstFailure = (list, now) => list.reduce((first, f) => Math.min(first, Number(f.first) || now), now);

/** "16:20:00" in the network log's time, so the report and the log's lines match. */
const hms = (ms) => netLog.stamp(ms).slice(11, 19);

/** What failed and when, and the network log from shortly before the first failure until now. Never keys, tokens or what was said. */
function report(app, failures, log, now, zone) {
  let s =
    app + (failures.length === 1 ? ': something went wrong' : ': ' + failures.length + ' things went wrong') + ', and this report got through now.\n\nWhat failed (times ' + zone + ', UTC' + netLog.stamp(now).slice(-6) + '):';
  for (const f of failures) {
    const first = Number(f.first),
      last = Number(f.last || first),
      count = f.count || 1,
      asked = f.kind === 'asked';
    s += '\n• ' + f.what + ': ';
    if (asked) s += 'Send report was tapped at ' + hms(first);
    else {
      s += (count === 1 ? 'failed at ' : 'failed ' + count + '× from ') + hms(first);
      if (count > 1) s += ' to ' + hms(last);
      if (has(f, 'resolved')) s += ', went through at ' + hms(Number(f.resolved));
      else if (f.kind === 'chief') s += ', still queued';
    }
    if (f.why) s += (asked ? ': ' : '. Last error: ') + f.why;
  }
  const from = firstFailure(failures, now) - LOG_BEFORE_MS,
    lines = excerpt(log, from, LOG_LINES);
  s += '\n\nNetwork log from ' + hms(from) + ' (' + lines.length + (lines.length === 1 ? ' line' : ' lines') + '; when each request started, what, request, target, result, duration, retry, sizes, network):\n';
  return s + (lines.length ? lines.join('\n') : '(no entries)');
}

/**
 * The log's lines from the time from on, the last max of them (each at most 1200 characters). A line is
 * stamped when its request started, so one still running at from counts too: a request that hung for
 * minutes before it failed was left out of the report.
 */
function excerpt(log, from, max) {
  const out = [];
  for (const line of String(log || '').split('\n')) {
    const t = netLog.time(line);
    if (t < 0 || (t < from && t + Math.max(0, duration(line)) < from)) continue;
    out.push(line.length > 1200 ? line.slice(0, 1200) + '…' : line);
  }
  return out.slice(-max);
}

/** How long a line's request took (its "123 ms" field), or -1. */
function duration(line) {
  const field = line.split(' | ').find((f) => /^\d{1,10} ms$/.test(f));
  return field ? parseInt(field, 10) : -1;
}

/**
 * What is reported of an assistant's failures: all of them, or, while the first assistant's go as
 * technical data, only those that can't. Empty: the report waits. When you tapped Send report, all go.
 */
function toReport(list, asData) {
  if (!asData || list.some((f) => f.kind === 'asked')) return list;
  return list.filter((f) => f[DATA] !== true);
}

/** What arrived as technical data (all up to then) leaves the list: not the second assistant's, not what you asked to report. */
const withoutDelivered = (list, upTo) => list.filter((f) => f[DATA] !== true || owner(f) > 0 || f.kind === 'asked' || Math.max(Number(f.last) || 0, Number(f.resolved) || 0) > upTo);

/** The lines of the network log a report may hold: none with another assistant's address. */
const ownLines = (log, otherHosts) =>
  String(log)
    .split('\n')
    .filter((line) => !otherHosts.some((h) => h && line.includes(h)))
    .join('\n');

// ------------------------------------------------------------------ on this computer

const FAILURES = 'outboxFailures',
  REPORT_TRIES = 'outboxReportTries',
  REPORT_NEXT = 'outboxReportNext',
  REPORT_ID = 'outboxReportId';

/** Per ctx: the timer, when it's due, and the flush under way. */
const APPS = new WeakMap();
function app(ctx) {
  if (!APPS.has(ctx)) APPS.set(ctx, { timer: null, due: 0, flushing: false, stopped: false });
  return APPS.get(ctx);
}

/** 1.2.0 called DATA "desk". */
function failures(ctx) {
  const v = ctx.prefs.get(FAILURES, []);
  return (Array.isArray(v) ? v : []).filter((f) => f && typeof f === 'object').map(({ desk, ...f }) => (desk === true ? { ...f, [DATA]: true } : f));
}

/** The report is a help, not a must: a full disk stops nothing here. */
function keep(ctx, list) {
  try {
    ctx.prefs.set(FAILURES, list);
  } catch (ex) {
    ctx.log('outbox: failures not kept: ' + ex.message);
  }
}

/**
 * Keeps a failure for the next report (addFailure), and makes sure a try is scheduled. Where the app's
 * technical data is taken, the first assistant's failures and those of none show up in it: the report
 * waits and is dropped once they arrived (delivered). cause: the error itself.
 */
function failure(ctx, key, kind, what, why, cause = null, assistant = NONE) {
  const data = assistant <= 0 && !!telemetry.problem(key, kind === 'chief' ? 'message' : kind, telemetry.error(cause));
  const list = addFailure(failures(ctx), key, kind, what, why, assistant, Date.now());
  const f = list.find((x) => x.key === key && !has(x, 'resolved'));
  if (f) f[DATA] = data;
  keep(ctx, list);
  schedule(ctx, delayMs(1));
}

/** The failure with this key went through in the end. */
function resolved(ctx, key) {
  telemetry.settled(key, key.startsWith('chief:') ? 'message' : key.startsWith('call:') ? 'call' : 'recording');
  const list = failures(ctx);
  if (!list.some((f) => f.key === key)) return;
  resolve(list, key, Date.now());
  keep(ctx, list);
}

/** An assistant was removed: its notes still waiting aren't tried any more (they stay, not sent) and its failures go. */
function forget(ctx, assistant) {
  for (const e of queued(ctx)) {
    if (flow.assistant(e.json) !== assistant) continue;
    try {
      writer().update(ctx, e.id(), (n) => {
        const now = Date.now();
        flow.dropAssistant(n.json, now);
        flow.event(n.json, now, 'its assistant was removed; not sent');
      });
    } catch {
      /* Deleted meanwhile. */
    }
  }
  keep(ctx, failures(ctx).filter((f) => owner(f) !== assistant));
  for (const k of [REPORT_TRIES, REPORT_NEXT, REPORT_ID]) ctx.prefs.remove(assistants.key(assistant, k));
}

/** What went as technical data, up to then, arrived. */
function delivered(ctx, upTo) {
  const list = failures(ctx),
    left = withoutDelivered(list, upTo);
  if (left.length < list.length) keep(ctx, left);
}

/** The technical data that waited was thrown away (switched off): the report tells of the failures instead. */
function dataLost(ctx) {
  const list = failures(ctx);
  if (!list.some((f) => f[DATA])) return;
  keep(ctx, list.map((f) => ({ ...f, [DATA]: false })));
  schedule(ctx, delayMs(1));
}

/** You let a note go (Don't send, discarded, deleted): what failed with it is no problem any more. */
function letGo(ctx, id, note) {
  const recording = 'recording:' + id,
    send = 'chief:' + (note.chiefRequest || '');
  telemetry.settled(recording, 'recording', true);
  telemetry.settled(send, 'message', true);
  link().take(ctx, flow.assistant(note), note.chiefRequest || '');
  const list = failures(ctx),
    left = list.filter((f) => f.key !== recording && f.key !== send);
  if (left.length < list.length) keep(ctx, left);
}

/** What you asked to report still waits. */
const asked = (ctx) => failures(ctx).some((f) => f.kind === 'asked');
/** Failures waiting for the next report. */
const failuresWaiting = (ctx) => failures(ctx).length;

/** Send report: the note's failure goes to its assistant's side now, or as soon as it takes it. */
function askReport(ctx, what, why, assistant = NONE) {
  const now = Date.now();
  keep(ctx, addFailure(failures(ctx), 'asked:' + now, 'asked', what, why, assistant, now));
  for (const a of assistants.all()) {
    ctx.prefs.set(assistants.key(a, REPORT_TRIES), 0);
    ctx.prefs.set(assistants.key(a, REPORT_NEXT), 0);
  }
}

/**
 * Something reached an assistant: what's waiting for it goes now. The other assistant's notes keep
 * their own times: it may still be out of reach.
 */
const worked = (ctx, assistant = 0) => void flush(ctx, assistant).catch((ex) => ctx.log('outbox: ' + ex.message));

/** The app started, the computer woke up or the network is back: what's waiting gets a try soon. */
function kick(ctx) {
  // Also for notes that wait for the transcript or the user: one may need its notification.
  if (waiting(ctx) || failuresWaiting(ctx) > 0 || queuedRecordings(ctx).size || link().pending(ctx)) schedule(ctx, 0);
}

const recent = (ctx) => writer().recent(ctx);

/** Notes on their way to an assistant that the outbox may send: due now, or waiting for their next try. */
function queued(ctx) {
  const now = Date.now();
  // chiefWaits: a call's message, which the link itself sends.
  return recent(ctx).filter((e) => e.json.chiefWaits === undefined && ['DUE', 'WAITING'].includes(flow.delivery(e.json, now)));
}

const waitingCount = (ctx) => queued(ctx).length;
const waiting = (ctx) => waitingCount(ctx) > 0;

/** The recordings of the queued notes: their attachments are kept until they're sent. Also those that wait for the transcript or your Send. */
function queuedRecordings(ctx) {
  const now = Date.now();
  return new Set(recent(ctx).filter((e) => !['NONE', 'SENT'].includes(flow.delivery(e.json, now))).map((e) => e.recordingId()));
}

const beingWritten = (ctx, e) => flow.meantForAssistant(e.json) && e.json.status === 'pending' && !has(e.json, 'speechAskedAt') && fs.existsSync(writer().recording(ctx, e.id()));

/** Notes that stopped going by themselves (too old, or the window ran out while it failed): told once, as a notification. */
function settle(ctx) {
  const now = Date.now(),
    LONG = 2 * 24 * 3600_000;
  for (const e of recent(ctx)) {
    const n = e.json;
    try {
      if (beingWritten(ctx, e) && !writer().transcribing(ctx, e.id()) && now - e.created() < LONG) {
        // Meant for an assistant, being written down when the app was stopped: say so.
        writer().update(ctx, e.id(), (x) => {
          x.json.speechAskedAt = now;
          flow.event(x.json, now, 'writing it down was cut off (the app was stopped); told you');
        });
        problems.notWritten(ctx, e, tr('The app was stopped while it was being written down.'));
        continue;
      }
      if (n.handsFree === true || has(n, 'chiefAskedAt') || !flow.meantForAssistant(n) || flow.sent(n)) continue;
      const settled = n.chiefQueued === true && !flow.fresh(n, now);
      if (!settled && flow.delivery(n, now) !== flow.Delivery.NEEDS_OK) continue;
      // Notes from long ago stay quiet: the list shows them as not sent.
      if (now - Math.max(flow.anchor(n), Number(n.chiefLastTry) || 0, Number(n.chiefFailedAt) || 0) > LONG) continue;
      writer().update(ctx, e.id(), (x) => {
        flow.settle(x.json, now);
        x.json.chiefAskedAt = now;
        flow.event(x.json, now, 'stopped going by itself; waits for you');
      });
      const fresh = writer().load(ctx, e.id());
      if (!fresh || !flow.transcribed(fresh.json)) continue;
      if (has(fresh.json, 'chiefFailed')) problems.notSent(ctx, fresh, fresh.json.chiefFailed + ' ' + tr("It doesn't go by itself any more."));
      else problems.waitsForYou(ctx, fresh);
    } catch (ex) {
      ctx.log('outbox: a note not settled: ' + ex.message); // Deleted meanwhile, or a full disk.
    }
  }
}

/** A flush is under way: another one asked for now leaves everything to it. */
const busy = (ctx) => app(ctx).flushing;

/**
 * Sends the queued notes that are due, each to its own assistant, then, for each assistant none of whose
 * notes failed, its failure report. force: one assistant (something just reached it: all of its notes
 * go), ALL (or true) or DUE. Schedules the next try. Resolves whether all went.
 */
async function flush(ctx, force = DUE) {
  const s = app(ctx);
  if (s.flushing || s.stopped) return false;
  s.flushing = true;
  if (typeof force === 'boolean') force = force ? ALL : DUE;
  try {
    const now = Date.now(),
      failed = assistants.all().map(() => false),
      went = assistants.all().map((a) => force === ALL || force === a);
    settle(ctx);
    link().settle(ctx);
    await link().flush(ctx); // What a call left: its messages, that it's over.
    // Once one went, messages get through again: the rest for it go too, also those not due yet.
    // One that can't be reached holds up only its own notes.
    for (let pass = 0; pass < 2; pass++)
      for (const e of queued(ctx)) {
        const a = flow.assistant(e.json);
        if (failed[a] || (!went[a] && flow.delivery(e.json, now) !== flow.Delivery.DUE)) continue;
        if ((await writer().sendNote(ctx, e.id(), -1, went[a] ? 'NOW' : 'AUTO')) !== null) failed[a] = true;
        else went[a] = true;
      }
    let ok = true;
    for (const a of assistants.all()) if (failed[a] || !(await sendReport(ctx, a, went[a]))) ok = false;
    return ok;
  } finally {
    s.flushing = false;
    if (!s.stopped) scheduleNext(ctx);
  }
}

/** The first assistant that is set up; failures of none go to it. */
const firstReady = (ctx) => assistants.ready(ctx)[0] || 0;

const mine = (ctx, list, a, first) => toReport(forAssistant(list, a, first), a === 0 && telemetry.delivers());

/** Sends an assistant's failure report, if there's one and it's due. False when it couldn't be sent. */
async function sendReport(ctx, assistant, force) {
  const { prefs } = ctx,
    k = (name) => assistants.key(assistant, name),
    list = mine(ctx, failures(ctx), assistant, firstReady(ctx)),
    now = Date.now();
  if (!list.length) return true;
  if (!force && reportNext(ctx, assistant, now) > now) return true;
  // Nobody to tell yet: kept for later.
  if (!link().ready(ctx, assistant) || !link().accepts(ctx, assistant, 'report')) {
    prefs.set(k(REPORT_NEXT), now + 15 * 60_000);
    return true;
  }
  let id = String(prefs.get(k(REPORT_ID), '') || '');
  if (id.length < 8) prefs.set(k(REPORT_ID), (id = newId()));
  // Only this assistant's part of the network log: lines with the other's address aren't its business.
  const text = report(appLine(ctx), list, ownLog(ctx, assistant), now, Intl.DateTimeFormat().resolvedOptions().timeZone || 'local');
  try {
    await link().need(ctx, assistant).report(id, text, []);
  } catch (ex) {
    const tries = (Number(prefs.get(k(REPORT_TRIES), 0)) || 0) + 1;
    prefs.set(k(REPORT_TRIES), tries);
    prefs.set(k(REPORT_NEXT), Date.now() + delayMs(tries));
    ctx.log("outbox: the failure report didn't go: " + ex.message);
    return false;
  }
  // Only what the report held goes; a failure kept meanwhile waits for the next.
  const reported = new Set(list.map((f) => f.key + '@' + f.last));
  keep(ctx, failures(ctx).filter((f) => !reported.has(f.key + '@' + f.last)));
  for (const name of [REPORT_TRIES, REPORT_NEXT, REPORT_ID]) prefs.remove(k(name));
  return true;
}

/** "Dictate & Delegate 2.0.0 (Windows 10.0.26100)". */
const appLine = (ctx) => appName() + ' ' + (ctx.version || '?') + ' (' + ({ darwin: 'macOS', win32: 'Windows' }[process.platform] || 'Linux') + ' ' + (process.getSystemVersion ? process.getSystemVersion() : require('os').release()) + ')';

/** A report's next try, never further off than the longest wait: a clock set back doesn't hold it up. */
const reportNext = (ctx, a, now) => Math.min(Number(ctx.prefs.get(assistants.key(a, REPORT_NEXT), 0)) || 0, now + delayMs(99));

/** This assistant's part of the network log. */
const ownLog = (ctx, assistant) => ownLines(netLog.read(), otherHosts(ctx, assistant));

/** The other assistants' hosts, when they differ from this one's. */
function otherHosts(ctx, assistant) {
  const own = link().host(ctx, assistant).toLowerCase();
  return assistants.all().filter((a) => a !== assistant).map((a) => link().host(ctx, a)).filter((h) => h && h.toLowerCase() !== own);
}

/** The next try: the earliest queued note's, or the report's. */
function scheduleNext(ctx) {
  const now = Date.now(),
    waits = assistants.all().map(() => false);
  let next = Infinity;
  const by = (at) => (next = Math.min(next, at));
  for (const e of queued(ctx)) {
    by(flow.delivery(e.json, now) === flow.Delivery.DUE ? now + 5_000 : Number(e.json.chiefNextTry) || now);
    waits[flow.assistant(e.json)] = true;
  }
  for (const e of recent(ctx)) {
    // Being written down for an assistant: a look in a few minutes, in case that was cut off.
    if (beingWritten(ctx, e)) by(now + 5 * 60_000);
    // A try under way: due again once it counts as cut off.
    if (flow.delivery(e.json, now) === flow.Delivery.SENDING) by(Number(e.json.chiefSending) + flow.SENDING_STALE_MS + 1_000);
  }
  // An assistant's report goes after its notes, when one of them got through; alone, at its own time.
  const list = failures(ctx),
    first = firstReady(ctx);
  for (const a of assistants.all()) if (!waits[a] && forAssistant(list, a, first).length) by(mine(ctx, list, a, first).length ? Math.max(now, reportNext(ctx, a, now)) : now + 3600_000);
  // The longer the newest of it waits, the rarer.
  if (link().pending(ctx)) by(now + Math.max(60_000, Math.min(3600_000, link().waiting(ctx) / 4)));
  if (link().visits(ctx)) by(now + link().TIMES.VISIT_EVERY_MS);
  if (next !== Infinity) schedule(ctx, Math.max(0, next - now));
}

/** A try within delay ms, unless one is scheduled sooner already. */
function soon(ctx, delay) {
  const s = app(ctx);
  if (!s.timer || s.due > Date.now() + delay) schedule(ctx, delay);
}

/** A try in delay ms. Replaces the one scheduled. */
function schedule(ctx, delay) {
  const s = app(ctx);
  clearTimeout(s.timer);
  s.timer = null;
  if (s.stopped) return;
  s.due = Date.now() + delay;
  s.timer = setTimeout(async () => {
    s.timer = null;
    try {
      await link().visit(ctx);
      // One is under way: it sets the next time itself.
      await flush(ctx, DUE);
    } catch (ex) {
      ctx.log('outbox: ' + ex.message);
      soon(ctx, 15 * 60_000); // A full disk, say: tried again later.
    }
  }, delay);
  if (s.timer.unref) s.timer.unref();
}

/** The app quits: no more tries; what waits is on the disk. */
function stop(ctx) {
  const s = app(ctx);
  s.stopped = true;
  clearTimeout(s.timer);
  s.timer = null;
}

const API = { failure, resolved, forget, delivered, dataLost, letGo, asked, failuresWaiting, askReport, worked, kick, recent, queued, waitingCount, waiting, queuedRecordings, settle, busy, flush, sendReport, soon, schedule, stop, failures };

/** The same functions with ctx filled in: outbox.failure(key, …). */
const bound = (ctx) => Object.fromEntries(Object.entries(API).map(([name, fn]) => [name, (...args) => fn(ctx, ...args)]));

module.exports = { ...API, ownLog, bound, FAILURES_MAX, LOG_LINES, NONE, ALL, DUE, DATA, delayMs, addFailure, resolve, forAssistant, firstFailure, report, excerpt, toReport, withoutDelivered, ownLines };
