'use strict';
// Port of SendWord.java. The send word: said at the end, it sends what you said so far, once Jev
// agrees it was meant to (ChatSession). Here are the settings and the matching: whole words, also as
// speech models mishear them.

/** Settings: the words, the voice that reads aloud, and how long a voice model may take. */
const SEND_WORDS = 'hfSendWords',
  VOICE = 'hfVoice',
  VOICE_WAIT_MS = 'hfVoiceWaitMs';

/**
 * One English word by default; the setting may hold several, comma-separated. "over" is also
 * ordinary speech ("until the concert is over"), so it only sends once Jev says you're done.
 */
const DEFAULT_SEND = 'over';

function words(prefs, key, fallback) {
  return list(prefs.get(key, fallback));
}

/**
 * A voice model slower than this to send a reply's audio is given up for the computer's own voice.
 * With a second request after 1 s (Voice), that one is a rare last resort.
 */
const DEFAULT_VOICE_WAIT_MS = 3000;

function voiceWaitMs(prefs) {
  const ms = Number(prefs.get(VOICE_WAIT_MS, DEFAULT_VOICE_WAIT_MS));
  return Math.max(500, Math.min(60_000, Number.isFinite(ms) ? ms : DEFAULT_VOICE_WAIT_MS));
}

/** "over, send ,  senden" → [over, send, senden]: comma- or line-separated, blanks dropped. */
function list(setting) {
  return String(setting == null ? '' : setting)
    .split(/[,\n]/)
    .filter((w) => normalize(w))
    .map((w) => w.trim());
}

/** Lower case, accents and punctuation gone, single spaces: "Das war's!" → "das wars". */
function normalize(s) {
  return String(s == null ? '' : s)
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * If the text ends with one of the words (a phrase of one or more words, as a whole word, case,
 * punctuation and accents ignored), the text without it; otherwise null. "Book the table. Over."
 * with [over] → "Book the table."
 */
function endsWith(text, wordList) {
  const t = String(text == null ? '' : text);
  const norm = normalize(t);
  for (const w of wordList) {
    const nw = normalize(w);
    if (!nw) continue;
    if (norm === nw || norm.endsWith(' ' + nw)) return cut(t, nw.split(' ').length);
  }
  return null;
}

/**
 * How many times in a row the text ends with one of the words: "…the two buses. Over. Over." with
 * [over] → 2, "…is over." → 1, none → 0. (The text sent keeps all but the last: "the period is
 * over. Over." keeps its sentence.)
 */
function endings(text, wordList) {
  let n = 0;
  for (let t = endsWith(text, wordList); t !== null; t = t === '' ? null : endsWith(t, wordList)) n++;
  return n;
}

/**
 * How the speech models wrote "over" when it was said to send ("…ship it on Monday, or.", "…still
 * there, Ova?", "…to the list. Hold on.", "Did it arrive, Oliver?"). Words at the very end that are
 * one of these are a send-word candidate: Jev decides whether they were meant to send.
 */
const HEARD_AS = { over: ['or', 'hold on', 'ova', 'ober', 'offer', 'oliver'] };

/** The send words and how each may come out of the speech model. */
function sendCandidates(wordList) {
  return wordList.flatMap((w) => [w, ...(HEARD_AS[normalize(w)] || [])]);
}

/**
 * Nothing but send words ("Over, over, over", also with a mishearing among them: "Over, or"):
 * never a message of its own. It has to begin with one: in "Offer or" or "Oliver. Over." the first
 * word may be yours.
 */
function onlySendWords(text, wordList) {
  if (!normalize(text)) return true;
  const all = sendCandidates(wordList);
  let exact = false;
  for (let t = String(text); normalize(t); ) {
    exact = endsWith(t, wordList) !== null;
    t = endsWith(t, all);
    if (t === null) return false;
  }
  return exact;
}

/**
 * What the text ends with, when that is only how a send word may be misheard: { word, before, apart },
 * the word in lower case, the text before it, and whether punctuation sets it apart from that;
 * otherwise null. "before" keeps its punctuation: "Did it work?" isn't "Did it work". Said twice as
 * sentences of their own ("Add milk. Hold on. Hold on."), both are gone from it; "Write to Oliver.
 * Oliver." keeps yours.
 */
function misheard(text, wordList) {
  if (endsWith(text, wordList) !== null) return null;
  const word = sendCandidates(wordList).map(normalize).find((w) => endsWith(text, [w]) !== null);
  if (!word) return null;
  const t = String(text).trim();
  let before = endsWith(t, [word]);
  const apart = SENTENCE_END.test(before) || /^\s*[,;:–—-]/.test(t.slice(before.length));
  for (let b = endsWith(before, [word]); b !== null && SENTENCE_END.test(b); b = endsWith(b, [word])) before = b;
  return { word, before, apart };
}

const SENTENCE_END = /[.?!…]$/;

/** The text without its last n words, and without the punctuation left before them. */
function cut(text, n) {
  let t = text.replace(/[^\p{L}\p{N}]+$/u, '');
  for (let i = 0; i < n; i++) {
    t = t.replace(/[\p{L}\p{N}'’`]+$/u, '');
    if (i < n - 1) t = t.replace(/[^\p{L}\p{N}]+$/u, '');
  }
  return t.replace(/[\s,;:–—-]+$/, '').trim();
}

module.exports = {
  SEND_WORDS,
  VOICE,
  VOICE_WAIT_MS,
  DEFAULT_SEND,
  DEFAULT_VOICE_WAIT_MS,
  HEARD_AS,
  words,
  voiceWaitMs,
  list,
  normalize,
  endsWith,
  endings,
  sendCandidates,
  onlySendWords,
  misheard,
};
