'use strict';
// Port of DictationService.java. Writes recordings down with the accurate speech model once they're
// over: a chat's final text (the hub hands over the sound), a recording kept to retry, a redo with
// another model. In the background, each on its own, with its tries and errors on the note. What a note
// is for goes on from there: to its assistant (note-flow.js), or back to its chat (ctx.hub.written).
// Also the home of the notes' common helpers: update() is the one way to change a note.
//
// Every function takes the app's ctx first (Java's Context); bound(ctx) is the same with ctx filled in.
// The notes are read and written at once (Java: under one lock), so nothing comes in between.
// Whoever shows them hears of every change: ctx.emit('notes', id).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { tr, appName } = require('./util');
const netLog = require('./net-log');
const flow = require('./note-flow');
const telemetry = require('./telemetry');
const audioFiles = require('./audio-files');
const assistants = require('./assistants');
const cloud = require('./cloud');
const problems = require('./problems');
const { HistoryEntry } = require('./history-entry');
const sonioxFile = require('./soniox-file');
const { busyPlan, notRun, Control, Cancelled, LIMITS } = require('./openrouter');
const { newId } = require('./link-client');

const outbox = () => require('./outbox');
const link = () => require('./link');

const { BYTES_PER_SECOND, SILENT_PEAK } = audioFiles;

/** Per ctx: the recordings being written down (Job by note ID), the notes being sent, and whether the app is quitting. */
const APPS = new WeakMap();
function app(ctx) {
  if (!APPS.has(ctx)) APPS.set(ctx, { jobs: new Map(), sending: new Map(), alive: true });
  return APPS.get(ctx);
}

// ------------------------------------------------------------------ notes

const changed = (ctx, id) => ctx.emit && ctx.emit('notes', id);

/** Loads a note, changes it and saves it. */
function update(ctx, id, change) {
  const e = ctx.history.get(id);
  if (!e) throw new Error(tr('This was deleted.'));
  change(e);
  ctx.history.save(e);
  changed(ctx, id);
}

/** The same for the note that sent a request (found by its ID); false when there is none. */
function changeByRequest(ctx, request, change) {
  const e = request ? ctx.history.list(300, 0).find((x) => x.json.chiefRequest === request) : null;
  if (!e) return false;
  change(e);
  ctx.history.save(e);
  changed(ctx, e.id());
  return true;
}

/** Saves a note as it is. */
function save(ctx, entry) {
  ctx.history.save(entry);
  changed(ctx, entry.id());
}

/** The note, or null (deleted, or it can't be read: exists tells them apart). */
function load(ctx, id) {
  try {
    return ctx.history.get(id);
  } catch (ex) {
    ctx.log('notes: one not read: ' + ex.message);
    return null;
  }
}

/** It's there, also when it can't be read. */
const exists = (ctx, id) => fs.existsSync(ctx.history.file(id));

/** The last 300, newest first; none when they can't be read. */
function recent(ctx) {
  try {
    return ctx.history.list(300, 0);
  } catch (ex) {
    ctx.log('notes: not read: ' + ex.message);
    return [];
  }
}

const versions = (ctx, recordingId) => ctx.history.versions(recordingId);

/** Deletes a note; nothing of it is a problem any more. Its sound and attachments are the caller's (Hub.delete). */
function remove(ctx, id) {
  const e = load(ctx, id);
  ctx.history.delete(id);
  if (e) outbox().letGo(ctx, id, e.json);
  problems.clear(ctx, id);
  changed(ctx, id);
}

const model = (ctx) => ctx.profile.fixedModel();
const hintWords = (ctx) => ctx.profile.hintWords();

/** Every call to OpenRouter starts here. Without a key nothing is recorded that couldn't be transcribed. */
function requireKey(ctx) {
  if (!ctx.openRouter.ready()) throw new Error(ctx.cloud && ctx.cloud.on() ? cloud.words('signed_out', '') : tr("Add your OpenRouter key in %1$s's Settings first.", appName()));
}

// ------------------------------------------------------------------ to an assistant

/** What the activity log calls sending it to an assistant, and its target. */
const LINK_STEP = 'link',
  LINK_TARGET = 'assistant';

/**
 * Hands what was said, with pasted text as context and the note's request ID, to an assistant (-1: the
 * one it's meant for), if NoteFlow lets it go for who asks:
 *   AUTO  only a fresh note that is due (the flow by itself),
 *   NOW   also one waiting for its next try (the assistant just took something),
 *   USER  any (you tapped Send: it's meant for the assistant from now on).
 * On failure the note keeps why; while it's fresh the outbox tries again by itself (same request ID, so
 * it never arrives twice). Resolves null when it's there (now or before), else why not.
 */
async function sendNote(ctx, id, assistant = -1, mode = 'USER') {
  const { sending } = app(ctx);
  // A second send of one (Retry while the outbox tries) waits its turn.
  while (sending.has(id)) await sending.get(id).catch(() => {});
  const p = netLog.forNote(id, () => sendNoteOnce(ctx, id, assistant, mode));
  sending.set(id, p);
  try {
    return await p;
  } finally {
    sending.delete(id);
  }
}

async function sendNoteOnce(ctx, id, to, mode) {
  const now = Date.now();
  let request = '',
    again = false,
    refusal = null,
    assistant = 0;
  try {
    // Claimed in one change: whether it may go, and its request ID saved before anything goes out.
    update(ctx, id, ({ json: n }) => {
      if (flow.sent(n)) return (refusal = '');
      if (mode === 'USER') {
        const a = to >= 0 ? assistants.clamp(to) : flow.assistant(n);
        if (!flow.meantForAssistant(n) || flow.assistant(n) !== a) flow.wantSent(n, a, now);
        flow.confirm(n, now);
      }
      const { DUE, WAITING, NEEDS_OK, NEEDS_TRANSCRIPT, SENDING, NONE } = flow.Delivery,
        d = flow.delivery(n, now);
      if (!(d === DUE || (d === WAITING && mode !== 'AUTO') || (d === NEEDS_OK && mode === 'USER')))
        return (refusal =
          d === NEEDS_TRANSCRIPT
            ? tr("It isn't written down yet.")
            : d === SENDING
              ? tr("It's being sent already.")
              : d === NONE
                ? tr("It isn't meant for an assistant.")
                : tr('It waits for you: open it to read it, then send it.'));
      request = String(n.chiefRequest || '');
      again = request !== '';
      if (request.length < 8) request = newId();
      assistant = flow.assistant(n);
      return flow.beginSend(n, request, assistant, now);
    });
  } catch (ex) {
    return friendly(ex);
  }
  if (refusal !== null) return refusal || null;
  const entry = load(ctx, id);
  if (!entry) return tr('This was deleted.');
  // chiefText: you sent it from a redo's version, whose words go.
  const said = String(entry.json.chiefText ?? entry.json.original ?? entry.text()),
    asked = performance.now();
  let failed = null,
    cause = null,
    files = null;
  try {
    const { attachments } = ctx,
      recordingId = entry.recordingId();
    files = await link().need(ctx, assistant).send(request, entry.json.call || '', said, flow.recordedAt(entry.json), attachments.pasted(recordingId), attachments.binaries(recordingId));
  } catch (ex) {
    cause = ex;
    failed = withDetail(friendly(ex), ex);
  }
  const never = !!cause && cause.name === 'LinkRefused' && !cause.again, // Trying again doesn't help: your Send, after you read why.
    ms = Math.round(performance.now() - asked),
    end = Date.now();
  telemetry.message({ assistant, noteId: id, request, ms, waitedFrom: flow.waitingSince(entry.json), tries: (Number(entry.json.chiefTries) || 0) + 1, why: cause });
  let saved;
  try {
    update(ctx, id, (e) => {
      const n = e.json;
      if (n.chiefRequest !== request) return; // It got there, and "no answer comes" was here first.
      const step = e.step(LINK_STEP, LINK_TARGET, ms, null, failed);
      if (files && files.files > 0) step.files = files.files;
      if (files && files.failed.length) step.filesFailed = files.failed.join('; ');
      flow.log(n, end - ms, LINK_STEP, 'assistant ' + (assistant + 1) + ' · request ' + request + (again ? ' (again)' : ''), ms, failed);
      if (never) flow.notSent(n, assistant, failed, end);
      else if (failed !== null) flow.sendFailed(n, failed, end);
      else flow.sendDone(n, end);
    });
    saved = load(ctx, id);
  } catch (ex) {
    return failed === null ? friendly(ex) : failed;
  }
  const key = 'chief:' + request,
    tries = saved ? Number(saved.json.chiefTries) || 0 : 0;
  if (failed !== null) {
    outbox().failure(ctx, key, 'chief', 'Note, request ' + request, failed, cause, assistant);
    if (saved && (tries >= 2 || flow.delivery(saved.json, Date.now()) === flow.Delivery.NEEDS_OK)) problems.notSent(ctx, saved, failed);
    return failed;
  }
  problems.clear(ctx, id);
  if (again || tries > 0) {
    outbox().resolved(ctx, key);
    outbox().worked(ctx, assistant);
  } else if (outbox().failuresWaiting(ctx) > 0 || outbox().waiting(ctx)) outbox().worked(ctx, assistant); // Messages get through: what waits goes too.
  return null;
}

// ------------------------------------------------------------------ writing it down

/** A recording being written down. Its control stops it (Stop trying), also mid-upload. */
class Job {
  constructor(id, recordingId) {
    this.id = id;
    this.recordingId = recordingId;
    /** Why it was only silence (shown instead of "no speech"), or null. */
    this.silent = null;
    this.control = new Control(LIMITS.RETRY_BUDGET_MS);
    /** Discard while it ran: the audio goes once it stopped. */
    this.discard = false;
    /** Stop trying was tapped: an answer that still comes is kept, but nothing more is started. */
    this.stopped = false;
    /** When you tapped stop (or Retry: again), and how many requests it took, for the technical data. */
    this.began = Date.now();
    this.again = false;
    this.parts = this.tries = 0;
    this.used = '';
  }
}

/** Where a recording's audio waits until it's written down (then it moves to the audio archive, which is pruned: never the same folder). */
const recordings = (ctx) => path.join(ctx.files.data, 'unsent');
const recording = (ctx, id) => path.join(recordings(ctx), id + '.pcm');

/** The note (or a redo of it) is being written down right now. */
const transcribing = (ctx, id) => [...app(ctx).jobs.values()].some((j) => j.id === id || j.recordingId === id);

/** Something is being written down right now. */
const busy = (ctx) => app(ctx).jobs.size > 0;

/** The recordings kept to retry: audio waiting, nothing writing it down. Newest first. */
function unfinished(ctx) {
  let names = [];
  try {
    names = fs.readdirSync(recordings(ctx));
  } catch (ex) {
    if (ex.code !== 'ENOENT') ctx.log('recordings kept to retry: not read: ' + ex.message);
  }
  return names
    .filter((n) => n.endsWith('.pcm') && !app(ctx).jobs.has(n.slice(0, -4)))
    .map((n) => ({ id: n.slice(0, -4), at: (fs.statSync(path.join(recordings(ctx), n), { throwIfNoEntry: false }) || { mtimeMs: 0 }).mtimeMs }))
    .sort((a, b) => b.at - a.at)
    .map((f) => f.id);
}

/** Notes whose writing down was cut off (the app stopped) say so, and can be retried. Returns their IDs (not the ones that failed or were stopped on purpose). */
function markOrphans(ctx) {
  const cut = [];
  for (const id of unfinished(ctx))
    try {
      const e = ctx.history.get(id);
      if (!e || e.json.status !== 'pending') continue;
      e.json.status = 'needs attention';
      flow.event(e.json, Date.now(), 'writing it down was cut off (the app was stopped)');
      flow.speechCut(e.json, Date.now());
      save(ctx, e);
      cut.push(id);
    } catch (ex) {
      ctx.log('a recording cut off not marked: ' + ex.message); // It still shows as unfinished.
    }
  return cut;
}

/** Writes a kept recording down (again), in the background. What the note is meant for goes on then. byItself: nobody clicked Retry, it's due (note-flow's againAt). Throws when it can't begin. */
function write(ctx, id, byItself = false) {
  const { jobs } = app(ctx);
  if (jobs.has(id)) return;
  requireKey(ctx);
  if (!fs.existsSync(recording(ctx, id))) throw new Error(tr('Its sound is gone. The text so far is in the history.'));
  const e = load(ctx, id);
  if (!e) throw new Error(tr('This was deleted.'));
  const again = 'transcribeFailed' in e.json || 'stoppedAt' in e.json;
  if (again)
    try {
      update(ctx, id, ({ json: n }) => {
        delete n.stoppedAt; // Retry goes on from a Stop trying.
        flow.event(n, Date.now(), byItself ? 'tried again by itself' : 'retry');
      });
    } catch (ex) {
      ctx.log('retry not noted: ' + ex.message); // It still runs.
    }
  const job = new Job(id, e.recordingId());
  job.again = again;
  job.byItself = byItself; // That it failed once more is on the note, and told nobody again.
  jobs.set(id, job);
  job.control.onRetry((attempt, waitMs, why) => ctx.hub && ctx.hub.writing(id, why));
  changed(ctx, id);
  job.done = netLog.forNote(id, () => transcribe(ctx, job));
}

/** Writes a recording down once more, with another model, as another version of it. Returns the version's ID. */
function redo(ctx, recordingId, withModel, id = crypto.randomUUID()) {
  if (!String(withModel || '').trim()) throw new Error(tr('Choose a model first.'));
  requireKey(ctx);
  const saved = ctx.archive.get(recordingId);
  if (!saved) throw new Error(tr('Audio has expired or was deleted. Text is still saved.'));
  fs.mkdirSync(recordings(ctx), { recursive: true });
  fs.copyFileSync(saved, recording(ctx, id));
  const e = HistoryEntry.create(id, withModel, fs.statSync(saved).size / BYTES_PER_SECOND);
  e.json.recordingId = recordingId;
  save(ctx, e);
  write(ctx, id);
  return id;
}

/** Stop trying: a wait ends, no new try starts; the recording stays to retry. */
function stopTrying(ctx, id) {
  const j = app(ctx).jobs.get(id);
  if (!j) return;
  j.stopped = true;
  j.control.cancel();
}

/** Throws a kept recording's audio away (once it stopped, if it's being written down). */
function discard(ctx, id) {
  const j = app(ctx).jobs.get(id);
  if (j) {
    j.discard = true;
    j.control.kill();
    return;
  }
  fs.rmSync(recording(ctx, id), { force: true });
  problems.clear(ctx, id);
  const e = load(ctx, id);
  if (e) {
    outbox().letGo(ctx, id, e.json);
    if (!['complete', 'no speech'].includes(e.json.status)) {
      const now = Date.now();
      e.json.status = 'audio discarded';
      flow.dropAssistant(e.json, now);
      flow.event(e.json, now, 'you discarded the audio');
      try {
        ctx.history.save(e);
      } catch (ex) {
        ctx.log('discarded, but not noted: ' + ex.message); // The note may still say unfinished.
      }
    }
  }
  changed(ctx, id);
}

const size = (file) => (fs.statSync(file, { throwIfNoEntry: false }) || { size: -1 }).size;
const even = (n) => n - (n % 2);

/** A tap (under 0.1 s: no word fits), or under a second of only digital silence (a microphone warming up). */
function nothingRecorded(pcm) {
  const bytes = size(pcm);
  return bytes >= 0 && (bytes < BYTES_PER_SECOND / 10 || (bytes < BYTES_PER_SECOND && audioFiles.peak(pcm, true) <= SILENT_PEAK));
}

/** At the app's start: recordings with nothing in them that wait for a retry become "no speech". Their audio is kept like any other's. */
function settleNothing(ctx) {
  for (const id of unfinished(ctx)) {
    const pcm = recording(ctx, id);
    try {
      const e = ctx.history.get(id);
      if (!e || e.json.status !== 'needs attention' || e.offset() !== 0 || !nothingRecorded(pcm)) continue;
      Object.assign(e.json, { status: 'no speech', offset: even(size(pcm)) });
      delete e.json.transcribeFailed;
      flow.event(e.json, Date.now(), 'nothing was recorded: settled as no speech');
      save(ctx, e);
      ctx.archive.retain(e.recordingId(), pcm);
      fs.rmSync(pcm, { force: true });
      outbox().resolved(ctx, 'recording:' + id);
      problems.clear(ctx, id);
    } catch (ex) {
      ctx.log('a recording with nothing in it not settled: ' + ex.message); // As it was, to retry or discard.
    }
  }
}

/**
 * Saves the job's copy of its note, unless the note was deleted meanwhile (then it stops). What the note
 * is for and its delivery (note-flow's OWNED) come from the saved note: a choice made while it's written
 * down is never overwritten by this copy.
 */
function saveJob(ctx, entry) {
  const saved = ctx.history.get(entry.id());
  if (!saved) throw new Error(tr('This was deleted.'));
  flow.merge(entry.json, saved.json);
  save(ctx, entry);
}

const shortModel = (id) => id.slice(id.indexOf('/') + 1);
/** "mai-transcribe-2 and gpt-transcribe": the models a plan uses. */
const models = (plan) => [...new Set(plan.map(([m]) => shortModel(m)))].join(' ' + tr('and') + ' ');

/** Only silence: what the input is, and where to look. */
const silence = (input) =>
  input
    ? tr("Only silence (%1$s), not sent. Is it muted, switched off in the system's sound settings, or used by another app?", input)
    : tr("Only silence from the microphone, not sent. Is it muted, switched off in the system's sound settings, or used by another app?");

/** Writes one recording down, chunk by chunk, resuming where an earlier try stopped. Never throws. */
async function transcribe(ctx, job) {
  const { id, control } = job,
    s = app(ctx),
    pcm = recording(ctx, id),
    began = Date.now();
  let failed = null,
    cancelled = false,
    empty = false,
    another = false;
  await null; // The caller goes on first.
  try {
    const entry = ctx.history.get(id);
    if (!entry) throw new Error(tr('This was deleted.'));
    another = entry.recordingId() !== id;
    const n = entry.json,
      length = size(pcm);
    if (length < 0) throw new Error(tr('Its sound is gone. The text so far is in the history.'));
    if (entry.offset() === 0 && nothingRecorded(pcm)) {
      // A tap, or stopped before the microphone gave anything: like "no speech", also when Stop trying
      // came right after. Nothing to retry, so nothing "needs attention".
      flow.event(n, Date.now(), 'nothing recorded (' + Math.floor((length * 1000) / BYTES_PER_SECOND) + ' ms): not sent to the speech model');
      n.offset = even(length);
    } else if (control.cancelled()) throw new Cancelled();
    // Only silence (digital zeros, as from a muted or blocked microphone): not sent to the speech model,
    // which would only say "no speech". A final result, like no speech: nothing to retry. Not under a
    // second (a tap; a microphone warming up).
    const peak = entry.offset() === 0 && length >= BYTES_PER_SECOND ? audioFiles.peak(pcm, true) : Infinity;
    if (peak <= SILENT_PEAK) {
      const input = String(n.input || '');
      n.silent = job.silent = silence(input);
      flow.event(n, Date.now(), 'the recording is only silence (peak ' + peak + (input ? ', input ' + input : '') + '): not sent to the speech model');
      n.offset = even(length); // Nothing of it to write down.
      saveJob(ctx, entry);
    }
    if (n.status === 'needs attention') n.status = 'pending';
    flow.speechBegins(n);
    delete n.speechAskedAt;
    // Meant for an assistant: should this be cut off, the outbox's look in a few minutes says so.
    if (flow.meantForAssistant(n)) outbox().soon(ctx, 5 * 60_000);
    await writeAll(ctx, job, entry, pcm, even(length));
    empty = !entry.text().trim();
    // "raw" stays what the speech model wrote; "original" and "processed" are the two versions you can
    // switch between and edit.
    if (!empty && !('raw' in n)) n.raw = n.original = entry.text();
    n.status = empty ? 'no speech' : 'complete';
    flow.speechDone(n);
    n.processingMs = (Number(n.processingMs) || 0) + Date.now() - began;
    saveJob(ctx, entry);
    outbox().resolved(ctx, 'recording:' + id);
    telemetry.dictation({ ...took(job), audioMs: Math.round(entry.duration() * 1000), result: empty ? 'no speech' : 'ok' });
    problems.clear(ctx, id);
    // Meant for an assistant: should this not send it (the app stopped meanwhile), the outbox does.
    if (flow.meantForAssistant(n)) outbox().soon(ctx, 45_000);
    if (!empty && another) ctx.history.prefer(entry);
    if (!ctx.archive.retain(entry.recordingId(), pcm)) ctx.log("a recording's sound isn't kept: no room");
    fs.rmSync(pcm, { force: true });
  } catch (ex) {
    cancelled = ex instanceof Cancelled || control.cancelled() || job.discard;
    // Quitting: cut off, not stopped by you. It stays "pending", so the next start goes on with it
    // (markOrphans) or the outbox says so.
    const shutdown = !s.alive && !job.stopped && !job.discard;
    failed = withDetail(friendly(ex), ex);
    if (!shutdown) {
      try {
        const e = ctx.history.get(id);
        if (e && !['complete', 'no speech'].includes(e.json.status)) {
          e.json.status = 'needs attention';
          if (cancelled) {
            e.json.stoppedAt = Date.now(); // From here on only your Retry goes on with it.
            e.json.transcribeFailed = failed;
            flow.event(e.json, Date.now(), 'writing it down stopped: ' + failed);
          } else flow.speechFailed(e.json, failed, Date.now());
          save(ctx, e);
        }
      } catch (no) {
        ctx.log('a failure not noted: ' + no.message); // The original error and the audio stay.
      }
      telemetry.dictation({ ...took(job), audioMs: Math.max(0, size(pcm) * 1000) / BYTES_PER_SECOND, result: cancelled ? 'stopped' : 'failed', why: cancelled ? null : ex });
      // For the next failure report: the recording is kept for Retry. Stop trying is yours.
      if (!cancelled && !job.byItself) outbox().failure(ctx, 'recording:' + id, 'recording', 'Recording (writing it down)', failed, ex);
    }
  }
  s.jobs.delete(id);
  try {
    if (job.discard) discard(ctx, id);
    if (s.alive) finished(ctx, job, failed, cancelled, empty, another);
  } catch (ex) {
    ctx.log('after writing it down: ' + (ex.stack || ex));
  }
  changed(ctx, id);
}

const took = (job) => ({ noteId: job.id, model: job.used, format: job.control.format, began: job.began, parts: job.parts, tries: job.tries, again: job.again });

/** The parts of a recording from where it stopped (entry.offset); each part's text, cost and offset are saved together. */
async function writeAll(ctx, job, entry, pcm, end) {
  const { control } = job,
    n = entry.json,
    first = entry.model();
  // No language: the speech models detect it, also when you switch mid-note.
  const words = hintWords(ctx);
  // Busy answers (429, 5xx) are tried again here, switching to the fallback model, not inside the call.
  control.busyTries = 0;
  const plan = busyPlan(first, ctx.profile.fallbackModel(first));
  let away = false; // OpenRouter couldn't write a part down, Soniox could: it gets the rest.
  for (let part = 1; entry.offset() < end; part++) {
    const chunk = audioFiles.readChunk(pcm, entry.offset()),
      firstTry = Date.now();
    let given = null,
      done = false;
    for (let round = 0; !away; round++) {
      if (control.cancelled() || !app(ctx).alive) throw new Cancelled();
      const use = plan[round][0];
      entry.beginRequest();
      saveJob(ctx, entry); // A lost response leaves an explicit unknown charge.
      const at = Date.now(),
        target = use + ' · part ' + part + ' · ' + audioFiles.elapsed(((chunk.nextOffset - entry.offset()) * 1000) / BYTES_PER_SECOND) + ' · try ' + (round + 1);
      job.parts = part;
      job.tries++;
      job.used = use;
      const note = () => control.formatNote && flow.event(n, at, control.formatNote);
      let result;
      try {
        result = await ctx.openRouter.transcribe(chunk.wav, use, words, control);
      } catch (ex) {
        const ms = Date.now() - at;
        if (ex.busy !== true) {
          const why = withDetail(friendly(ex), ex);
          note();
          entry.step('speech', use, ms, null, why);
          flow.log(n, at, 'speech', target, ms, why);
          saveJob(ctx, entry);
          if (ex instanceof Cancelled || control.cancelled()) throw ex;
          given = ex;
          break;
        }
        // Nothing was written down; a 429 or 503 wasn't run, so it wasn't charged either.
        if (notRun(ex.status)) n.unconfirmed = Math.max(0, (Number(n.unconfirmed) || 0) - 1);
        entry.step('speech', use, ms, null, ex.message);
        flow.log(n, at, 'speech', target, ms, ex.message);
        saveJob(ctx, entry);
        if (round + 1 >= plan.length) {
          given = new Error(tr('Tried %1$d times over %2$d s (%3$s), all busy. Last answer: %4$s', round + 1, Math.ceil((Date.now() - firstTry) / 1000), models(plan), ex.message), { cause: ex });
          break;
        }
        const next = plan[round + 1][0],
          pause = Math.max(plan[round + 1][1], next === use ? Math.min(ex.retryAfterMs || 0, 60_000) : 0);
        plan[round + 1] = [next, pause];
        control.retrying(round + 1, pause, ex.shortWhy() + (next === use ? '' : ', ' + tr('now with %1$s', shortModel(next))));
        if (pause > 0) await control.pause(pause);
        continue;
      }
      const ms = Date.now() - at;
      note();
      entry.accept(result, chunk.nextOffset);
      entry.step('speech', use, ms, result.cost, null);
      flow.log(n, at, 'speech', target, ms, null);
      if (use !== first) n.fallbackUsed = use;
      saveJob(ctx, entry); // Text, cost and resume offset commit together.
      done = true;
      break;
    }
    if (done) continue;
    // Not with OpenRouter: your own key for Soniox, which is another account.
    if (!away && !sonioxFile.ready(ctx)) throw given;
    if (control.cancelled() || !app(ctx).alive) throw new Cancelled();
    if (!away) control.retrying(1, 0, tr('now with %1$s', 'Soniox'));
    entry.beginRequest();
    saveJob(ctx, entry);
    const at = Date.now(),
      use = sonioxFile.MODEL,
      target = use + ' · part ' + part + ' · ' + audioFiles.elapsed(((chunk.nextOffset - entry.offset()) * 1000) / BYTES_PER_SECOND);
    job.parts = part;
    job.tries++;
    job.used = use;
    let result;
    try {
      result = await sonioxFile.transcribe(ctx, chunk.wav, words, control);
    } catch (ex) {
      const ms = Date.now() - at,
        why = sonioxFile.why(ex);
      n.unconfirmed = Math.max(0, (Number(n.unconfirmed) || 0) - 1);
      entry.step('speech', use, ms, null, why);
      flow.log(n, at, 'speech', target, ms, why);
      saveJob(ctx, entry);
      if (ex instanceof Cancelled || control.cancelled()) throw ex;
      if (!given) throw new Error(tr("Soniox couldn't do it either: %1$s", why), { cause: ex });
      throw new Error(sonioxFile.both(withDetail(friendly(given), given), ex), { cause: given });
    }
    away = true;
    const ms = Date.now() - at;
    entry.accept(result, chunk.nextOffset);
    entry.addCost('sonioxCost', result.cost);
    entry.step('speech', use, ms, result.cost, null);
    flow.log(n, at, 'speech', target, ms, null);
    n.fallbackUsed = use;
    saveJob(ctx, entry);
  }
}

/** A recording is written down (or not): its chat hears of it, and what it's for goes on. */
function finished(ctx, job, failed, cancelled, empty, another) {
  const { id } = job,
    notice = (text) => ctx.emit && ctx.emit('notice', text),
    shown = !another && !!ctx.hub && ctx.hub.written(id, failed);
  if (failed === null && !empty) {
    if (!shown && !another) notice(tr("What you said earlier is written down now. It's in the history."));
    // After Stop trying the text is kept (it was paid for), but nothing starts by itself. What the note
    // is for comes from the note: a retry from anywhere, or after the app was stopped, goes on to the
    // assistant it was meant for.
    const e = job.stopped ? null : load(ctx, id),
      d = e ? flow.delivery(e.json, Date.now()) : 'NONE';
    if (d === flow.Delivery.DUE) sendNote(ctx, id, -1, 'AUTO').catch((ex) => ctx.log('send: ' + (ex.stack || ex)));
    else if (d === flow.Delivery.NEEDS_OK) problems.waitsForYou(ctx, e);
  } else if (failed === null) {
    const e = job.silent !== null ? load(ctx, id) : null;
    if (e) problems.silent(ctx, e, job.silent);
  } else if (!cancelled && !job.discard) {
    const e = load(ctx, id);
    if (another) {
      // A redo that failed: the note stays as it was, its audio is still in the archive, so the copy
      // goes and Redo can be tapped again.
      fs.rmSync(recording(ctx, id), { force: true });
      if (e) update(ctx, id, (x) => Object.assign(x.json, { status: 'redo failed', transcribeFailed: failed }));
      notice(tr('Redo failed: %1$s The text is unchanged; you can try again.', failed));
    } else if (e && !job.byItself) problems.notWritten(ctx, e, failed); // Fail loudly, until it's written down or discarded.
  }
  // The next one that waits follows at once when this one worked; else the service may still be away.
  if (ctx.hub && ctx.hub.writeAgain) ctx.hub.writeAgain(failed === null ? 0 : 60_000);
}

// ------------------------------------------------------------------ in words

const FILES = /^(ENOSPC|EDQUOT|ENOENT|EACCES|EPERM|EISDIR|ENOTDIR|EROFS|EIO|EMFILE|ENFILE|EBUSY|EEXIST)$/;
const NETWORK = /^(ECONN|ETIMEDOUT|ENOTFOUND|EAI_|EPIPE|ENETUNREACH|ENETDOWN|EHOSTUNREACH|EHOSTDOWN|UND_ERR|ERR_TLS|ERR_SSL|CERT_|UNABLE_TO|DEPTH_ZERO|SELF_SIGNED)/;

/** An error whose message was written for you: a plain Error of the app's own, or one of its classes. */
const own = (ex) => typeof ex.friendly === 'string' || ex.busy === true || (ex.constructor === Error && !ex.code) || ex instanceof cloud.CloudError || ['HttpError', 'Refused', 'Cancelled'].includes(ex.name);

/** What went wrong, in words that say what to do. */
function friendly(ex) {
  if (typeof ex === 'string') return ex;
  const message = String((ex && ex.message) || ''),
    code = String((ex && (ex.code || (ex.cause && ex.cause.code))) || '');
  if (ex && message) {
    if (ex.name === 'Later') return tr('No connection: %1$s.', link().words(message));
    if (ex.name === 'LinkRefused') return tr("It wasn't taken: %1$s.", message);
    if (own(ex)) return ex.friendly || message;
  }
  if (FILES.test(code)) return tr("%1$s couldn't read or write its files. Check available storage, then retry.", appName());
  if (NETWORK.test(code) || (ex && !/^app error|^$/.test(netLog.classify(ex)))) return tr('The connection to OpenRouter was lost. Check your internet connection, then retry.');
  return tr('Could not complete this action. Check microphone permission, available storage and your saved key, then retry.');
}

/** Plain words plus what technically went wrong, unless the words carry it already. */
function withDetail(words, ex) {
  if (!ex || typeof ex === 'string' || words.includes('HTTP ') || own(ex) || ['Later', 'LinkRefused'].includes(ex.name)) return words;
  const kind = netLog.classify(ex),
    message = String(ex.message || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!kind || kind.startsWith('app error')) return words + ' (' + (!message || words.includes(message) ? ex.name || 'Error' : message) + ')';
  return words + ' (' + kind + (!message || message === kind ? '' : ': ' + message) + ')';
}

// ------------------------------------------------------------------ the app's start and end

/** At the app's start, once ctx.hub is there. The hub itself goes on with what was cut off (markOrphans, write). */
function start(ctx) {
  app(ctx).alive = true;
  settleNothing(ctx);
  outbox().kick(ctx);
}

/** The app quits: what's being written down stops and goes on at the next start. Resolves once it has stopped. */
async function stop(ctx) {
  const s = app(ctx);
  s.alive = false;
  const jobs = [...s.jobs.values()];
  for (const j of jobs) j.control.kill();
  await Promise.allSettled(jobs.map((j) => j.done));
}

const API = {
  update, changeByRequest, save, load, exists, recent, versions, delete: remove, model, hintWords, requireKey, sendNote, recordings, recording, transcribing, busy, unfinished, markOrphans, write, redo, stopTrying, discard, settleNothing, start, stop,
};

/** The same functions with ctx filled in: writer.load(id), writer.update(id, change)… */
const bound = (ctx) => ({ ...Object.fromEntries(Object.entries(API).map(([name, fn]) => [name, (...args) => fn(ctx, ...args)])), friendly, withDetail });

module.exports = { ...API, bound, friendly, withDetail, nothingRecorded, shortModel, LINK_STEP, LINK_TARGET };
