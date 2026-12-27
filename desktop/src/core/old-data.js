'use strict';
// What 1.2.0 and before kept beside the history becomes recordings like any other, at the app's start:
//
//   transcripts/        live transcripts and conversations, files of their own (OldTranscripts.java)
//   recording.pcm       a dictation that wasn't written down when the app was closed
//   call-recordings/    what was said in a call and couldn't be written down
//   call-sounds/        what a call left that the app was closed in
//
// Everything is copied, never moved: whoever goes back to 1.2.0 finds it there. A list in the settings
// (TAKEN) says what was taken over, so it's done once, also when the recording was deleted since;
// after a month the old files go, except a conversation's sound: 1.2.0 kept that only for who wanted it, for good. What can't be taken over is said, stays, and is tried again at the
// next start.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { tr } = require('./util');
const { Chat, Item, said, english } = require('./chat');
const { HistoryEntry } = require('./history-entry');
const { BYTES_PER_SECOND } = require('./audio-files');
const flow = require('./note-flow');

/** Setting: { "transcripts/20261203-140512.json": when }. */
const TAKEN = 'oldTaken';
const KEEP_MS = 30 * 24 * 3600_000;
const BYTES_PER_MS = BYTES_PER_SECOND / 1000;

/** The same ID each time (Java's UUID.nameUUIDFromBytes): taken over twice, it's still one recording. */
function nameId(text) {
  const h = crypto.createHash('md5').update(text, 'utf8').digest();
  h[6] = (h[6] & 0x0f) | 0x30;
  h[8] = (h[8] & 0x3f) | 0x80;
  return h.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

const names = (dir) => {
  try {
    return fs.readdirSync(dir);
  } catch (ex) {
    if (ex.code === 'ENOENT') return [];
    throw ex;
  }
};

async function bring(ctx) {
  const taken = { ...(ctx.prefs.get(TAKEN, {}) || {}) }, now = Date.now(), wrong = [];
  /** One of them: name is what the list calls it, file what is there, take() does it. */
  const one = async (name, file, take) => {
    try {
      if (taken[name]) {
        if (now - taken[name] > KEEP_MS) fs.rmSync(file, { recursive: true, force: true });
        return;
      }
      await take();
      taken[name] = now;
      ctx.prefs.set(TAKEN, taken);
    } catch (ex) {
      ctx.log(`old data: ${name}: ${(ex && ex.stack) || ex}`);
      wrong.push(`${name}: ${ex.message}`);
    }
  };
  const { files } = ctx, at = (file) => Math.trunc(fs.statSync(file).mtimeMs);
  for (const n of safely(files.transcripts, wrong)) if (n.endsWith('.json')) await one('transcripts/' + n, path.join(files.transcripts, n), () => transcript(ctx, n.slice(0, -5)));
  if (fs.existsSync(files.recording)) {
    const id = String(ctx.prefs.get('sessionId', '') || '');
    // It's one file, used again and again: which one it is, is a part of its name here.
    await one(`recording.pcm ${id} ${at(files.recording)}`, files.recording, () => sound(ctx, id || nameId('recording ' + at(files.recording)), files.recording, Number(ctx.prefs.get('sessionCreated', 0)) || at(files.recording), tr('The app was closed before it was written down.')));
  }
  for (const n of safely(files.callRecordings, wrong)) {
    const file = path.join(files.callRecordings, n);
    if (n.endsWith('.pcm')) await one('call-recordings/' + n, file, () => sound(ctx, n.slice(0, -4), file, at(file), tr('From a call.')));
  }
  for (const n of safely(files.callSounds, wrong)) {
    const dir = path.join(files.callSounds, n);
    if (fs.statSync(dir).isDirectory()) await one('call-sounds/' + n, dir, () => call(ctx, n, dir));
  }
  if (wrong.length) ctx.problem({ id: 'old-data', title: tr("Something of the version before couldn't be taken over"), text: wrong.join('\n') + '\n' + tr("It's still there, and tried again at the next start.") });
}

function safely(dir, wrong) {
  try {
    return names(dir);
  } catch (ex) {
    wrong.push(`${path.basename(dir)}: ${ex.message}`);
    return [];
  }
}

const save = (ctx, e) => {
  require('./writer').save(ctx, e);
  ctx.emit('notes', e.id());
};

// ------------------------------------------------------------------ transcripts

function transcript(ctx, old) {
  const e = entry(JSON.parse(fs.readFileSync(path.join(ctx.files.transcripts, old + '.json'), 'utf8')), old);
  if (!e || ctx.history.get(e.id())) return;
  const wav = path.join(ctx.files.transcripts, old + '.wav');
  save(ctx, e);
  if (fs.existsSync(wav)) keepWav(ctx, e.id(), wav);
}

/** Its sound, when it was kept: a WAV with a 44-byte header. */
function keepWav(ctx, id, wav) {
  const pcm = wav + '.pcm';
  try {
    fs.writeFileSync(pcm, fs.readFileSync(wav).subarray(44));
    ctx.archive.retain(id, pcm);
  } finally {
    fs.rmSync(pcm, { force: true });
  }
}

/** One file as a recording; null: nobody said anything in it. */
function entry(o, old) {
  const chat = new Chat(), add = (who, number, x, text, more = {}) => chat.add(Object.assign(new Item(), { who, number, at: Number(x.at) || 0, text }, more));
  const turns = Array.isArray(o.turns) ? o.turns.filter((x) => x && typeof x === 'object') : [];
  const numbers = new Map(), number = (label) => {
    if (/^[A-Z]$/.test(label)) return label.charCodeAt(0) - 64;
    if (!numbers.has(label)) numbers.set(label, numbers.size + 1);
    return numbers.get(label);
  };
  for (const x of turns) {
    const text = String(x.text || '').trim();
    if (x.kind === 'note' || x.kind === 'gap' || !text || x.greeting) continue;
    if (o.kind === 'conversation') add(x.who === 'me' ? 'ME' : 'OTHER', x.who === 'me' ? 0 : 2, x, text, { lang: String(x.lang || ''), tr: String(x.tr || ''), trLang: String(x.trLang || '') });
    else if (String(x.speaker || '').startsWith('~') || (!x.speaker && text.startsWith('['))) add('OTHER', 1, x, text.startsWith('[') ? text : `[${text}]`);
    else add('OTHER', number(String(x.speaker || '')), x, text);
  }
  if (!chat.items.length) return null;
  const e = HistoryEntry.create(nameId('transcript ' + old), '', (Number(o.recordedMs) || 0) / 1000), text = said(chat.items, english, true);
  Object.assign(e.json, { created: Number(o.startedAt) || Date.now(), endedAt: Number(o.endedAt) || Number(o.startedAt) || 0, status: 'complete', chat: chat.json(), parts: 1, text, original: text, page: old });
  return e;
}

// ------------------------------------------------------------------ sound nobody wrote down

/**
 * Sound that waits: a recording whose missing words are a gap, which the hub writes down from it
 * (fill). What a note already has of it stays; nothing of it goes to anybody by itself.
 */
function sound(ctx, id, file, created, why, words = '') {
  if (!/^[A-Za-z0-9-]{1,80}$/.test(id)) throw new Error('not a recording: ' + id);
  const size = fs.statSync(file).size, length = Math.floor(size / BYTES_PER_MS), was = ctx.history.get(id);
  if (was && (was.json.chat || ['complete', 'no speech', 'audio discarded'].includes(was.json.status))) return; // It was written down after all.
  if (length < 300 && !words) return; // A tap.
  const e = was || HistoryEntry.create(id, '', 0), chat = new Chat(), text = words || e.text().trim(), from = Math.min(length, Math.floor((Number(e.json.offset) || 0) / BYTES_PER_MS));
  const at = was ? was.created() : created;
  if (text) chat.add(Object.assign(new Item(), { who: 'ME', at, text, from: 0, to: from }));
  if (length > from) chat.add(Object.assign(new Item(), { who: 'GAP', at, from, to: length }));
  Object.assign(e.json, { created: at, duration: length / 1000, status: 'complete', chat: chat.json(), parts: 1, text, original: text, interrupted: true });
  delete e.json.transcribeFailed;
  flow.event(e.json, Date.now(), 'taken over from the version before: ' + why);
  const target = ctx.hub.file(id, 0);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(file, target);
  ctx.archive.retain(id, file);
  save(ctx, e);
}

/** A call the app was closed in: its folder is gathered into one file, in a copy. */
async function call(ctx, id, dir) {
  const copy = await fs.promises.mkdtemp(path.join(ctx.files.data, '.old-call-'));
  try {
    await fs.promises.cp(dir, copy, { recursive: true });
    const left = await gather(copy), at = Math.trunc(fs.statSync(dir).mtimeMs);
    if (left.sound) sound(ctx, id, left.sound, at, tr('Left from a call.'), left.words);
    else if (left.words && !ctx.history.get(id)) {
      const e = HistoryEntry.create(id, '', 0), chat = new Chat();
      chat.add(Object.assign(new Item(), { who: 'ME', at, text: left.words }));
      Object.assign(e.json, { created: at, status: 'complete', chat: chat.json(), parts: 1, text: left.words, original: left.words });
      save(ctx, e);
    }
    if (left.damaged) ctx.problem({ id: 'old-call:' + id, title: tr('Part of a call is lost'), text: left.damaged });
  } finally {
    await fs.promises.rm(copy, { recursive: true, force: true });
  }
}

const STATE = 'state.json';
const NOTE = 'note.pcm';

/** A file's length, 0 without one. */
function size(file) {
  try {
    return fs.statSync(file).size;
  } catch (ex) {
    return 0;
  }
}

function remove(file) {
  fs.rmSync(file, { force: true });
}

/**
 * Puts what a call left in its folder in one recording, in order, needing no room of its own (each
 * file is appended, then deleted): { words, sound: its file or null, damaged: what to say when some of
 * it couldn't be read, else '' }. It may be cut off and run again: a file's name says where it was appended, so it's never
 * there twice.
 */
async function gather(dir) {
  const { readFile, readdir, rename, open } = fs.promises;
  let words = '';
  let from = 0;
  let stay = new Set();
  let lengths = {};
  try {
    const o = JSON.parse(await readFile(path.join(dir, STATE), 'utf8'));
    words = o.words || '';
    from = o.from || 0;
    stay = new Set(o.parts || []);
    lengths = o.lengths || {};
  } catch (ex) {
    /* None, or not readable: all its sound is there. */
  }
  const parts = new Map();
  // A part's own file (pcm) sorts after the one written while it went on (going): it's whole, and
  // both are there if a kill came between the two.
  for (const name of (await readdir(dir)).sort()) {
    const m = /^(\d{8})\.(pcm|going)(\.at-\d+)?$/.exec(name);
    if (!m) continue;
    const number = Number(m[1]);
    if (number < from && !stay.has(number)) remove(path.join(dir, name));
    else {
      if (parts.has(number)) remove(path.join(dir, parts.get(number)));
      parts.set(number, name);
    }
  }
  const out = path.join(dir, NOTE);
  let damaged = false;
  let missing = 0; // How much of it, in bytes (0: not known).
  for (const number of [...parts.keys()].sort((a, b) => a - b)) {
    let name = parts.get(number);
    const at = name.indexOf('.at-');
    let start;
    if (at >= 0) start = Number(name.slice(at + 4));
    else {
      start = size(out);
      await rename(path.join(dir, name), path.join(dir, name + '.at-' + start));
      name += '.at-' + start;
    }
    let pcm;
    try {
      pcm = await readFile(path.join(dir, name));
    } catch (ex) {
      damaged = true; // The rest of the call mustn't wait for it.
      pcm = Buffer.alloc(0);
    }
    // Not the one written while it went on: a kill may leave it short.
    const due = name.includes('.pcm') ? lengths[number] || 0 : 0;
    if (pcm.length < due) {
      damaged = true;
      missing += due - pcm.length;
    }
    const fd = await open(out, fs.existsSync(out) ? 'r+' : 'w', 0o600);
    try {
      await fd.truncate(start);
      const even = pcm.length & ~1; // Whole samples.
      for (let done = 0; done < even; ) done += (await fd.write(pcm, done, even - done, start + done)).bytesWritten;
    } finally {
      await fd.close();
    }
    remove(path.join(dir, name));
  }
  const damage = missing > 0 ? tr('%1$d s of it can\'t be read from storage and are missing.', Math.max(1, Math.round(missing / BYTES_PER_SECOND))) : tr('Some of it can\'t be read from storage.');
  return { words, sound: size(out) > 0 ? out : null, damaged: damaged ? damage : '' };
}

module.exports = { bring, entry, nameId, TAKEN, KEEP_MS };
