'use strict';
// Port of SonioxFile.java. Writing a recording down with the user's own Soniox key, when OpenRouter can't
// do it at all: no credit, a refused key, not reachable, every model busy. Soniox takes a file, writes it
// down in the background and is asked until it's done. The file and the text are deleted there afterwards
// (what can't be deleted goes there by itself after 30 days).

const { tr } = require('./util');
const netLog = require('./net-log');
const flac = require('./flac');
const scrub = require('./scrub');
const talkAccess = require('./talk-access');
const { exchange, Control, Cancelled } = require('./exchange');
const { BYTES_PER_SECOND } = require('./audio-files');

const MODEL = 'soniox/stt-async-v6';
/** Dollars per hour of sound, list price of December 2026: Soniox reports no cost. */
const HOUR = 0.1;
/** How often it's asked whether it's done, and for how long. Lowered by tests. */
const TIMES = { ASK_MS: 1_000, DONE_MS: 180_000 };
const BOUNDARY = 'dictate-and-delegate-7d1f0c52b9';

/** Soniox answered with an error. */
class Failed extends Error {
  /** passing: Soniox has trouble for the moment (HTTP 429, 5xx), asking again may help. */
  constructor(message, passing = false) {
    super(message);
    this.passing = passing;
    this.name = 'SonioxFailed';
  }
}

/** There is a key for it, and Soniox isn't switched off among the live services that take over. */
function ready(ctx) {
  if ((ctx.cloud && ctx.cloud.on()) || !talkAccess.sonioxKey(ctx)) return false;
  return talkAccess.which(ctx, false) === talkAccess.SONIOX || talkAccess.backups(ctx, false).includes(talkAccess.SONIOX);
}

function ask(what, method, url, key, control, body = null, type = '') {
  if (control.cancelled()) throw new Cancelled();
  return netLog.request('Soniox ' + what, method, url, async (net) => {
    const r = await exchange(url, { method, headers: { Authorization: 'Bearer ' + key, ...(body && { 'Content-Type': type }) }, body, readMs: 30_000, net, control });
    net.status(r.status);
    let json = {};
    try {
      json = JSON.parse(r.text) || {};
    } catch {
      /* A delete answers with nothing. */
    }
    if (r.status >= 400) {
      const said = scrub.answer(String(json.message || json.error_message || ''), typeof body === 'string' ? body : '').slice(0, 300);
      net.body(said);
      throw new Failed('HTTP ' + r.status + (said ? ': ' + said : ''), r.status === 429 || r.status >= 500);
    }
    return json;
  });
}

/** An answer that got lost, or that Soniox couldn't give for a moment, is asked for again: no reason to order (and pay) it anew. */
async function look(what, url, key, control) {
  for (let lost = 1; ; lost++) {
    try {
      return await ask(what, 'GET', url, key, control);
    } catch (ex) {
      if ((ex instanceof Failed && !ex.passing) || ex instanceof Cancelled || control.cancelled() || lost > 3) throw ex;
    }
    await control.pause(TIMES.ASK_MS);
  }
}

function idOf(r) {
  const id = String(r.id || '');
  if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) throw new Failed('an answer without an ID');
  return id;
}

const form = (data) =>
  Buffer.concat([
    Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="recording.flac"\r\nContent-Type: audio/flac\r\n\r\n`),
    data,
    Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
  ]);

const price = (bytes) => Number(((HOUR * bytes) / (3600 * BYTES_PER_SECOND)).toFixed(8));

/** Its text and what it costs: { text, cost }. Throws Cancelled when stopped, else with why. */
async function transcribe(ctx, wav, words = [], control = new Control()) {
  const base = talkAccess.sonioxApi() + '/v1',
    key = talkAccess.sonioxKey(ctx);
  // Deleted there, also when the recording was given up. That it couldn't be is in the network log.
  const forget = (url) => ask('delete', 'DELETE', url, key, new Control(0)).catch(() => {});
  let file = '',
    job = '',
    over = false;
  Object.assign(control, { format: 'flac', formatNote: '' });
  try {
    const small = await flac.fromWavInBackground(Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength));
    file = idOf(await ask('upload', 'POST', base + '/files', key, control, form(small), 'multipart/form-data; boundary=' + BOUNDARY));
    const body = { file_id: file, model: MODEL.slice(MODEL.indexOf('/') + 1), ...(words.length && { context: { terms: words } }) };
    job = idOf(await ask('transcribe', 'POST', base + '/transcriptions', key, control, JSON.stringify(body), 'application/json'));
    const until = Date.now() + TIMES.DONE_MS;
    while (!over) {
      if (Date.now() > until) throw new Failed(`no text after ${TIMES.DONE_MS / 1000} s`);
      await control.pause(TIMES.ASK_MS);
      const r = await look('status', base + '/transcriptions/' + job, key, control);
      over = r.status === 'completed' || r.status === 'error';
      if (r.status === 'error') throw new Failed(String(r.error_message || r.error_type || 'error'));
    }
    const r = await look('text', base + '/transcriptions/' + job + '/transcript', key, control);
    if (typeof r.text !== 'string') throw new Failed('no text in the answer');
    return { text: r.text.trim(), cost: price(wav.length - 44) };
  } finally {
    if (job && over) await forget(base + '/transcriptions/' + job);
    if (file) await forget(base + '/files/' + file);
  }
}

/** What went wrong, for the note. */
function why(ex) {
  const kind = netLog.classify(ex);
  return ex instanceof Failed || !kind || kind.startsWith('app error') ? String(ex.message) : kind;
}

/** Both failed. first: what OpenRouter's failure said. */
const both = (first, ex) => first + ' ' + tr("Soniox couldn't do it either: %1$s", why(ex));

module.exports = { MODEL, TIMES, Failed, ready, transcribe, price, why, both };
