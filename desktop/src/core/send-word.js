'use strict';
// Port of SendWord.java. The send word: said at the end, it sends what you said so far, once Jev
// agrees it was meant to (ChatSession). Here are the settings and the matching: whole words, and what
// the live text wrote instead.

/** Settings: the words, the voice that reads aloud, and how long a voice model may take. */
const SEND_WORDS = 'hfSendWords',
  VOICE = 'hfVoice',
  VOICE_WAIT_MS = 'hfVoiceWaitMs';

/**
 * One English word by default; the setting may hold several, comma-separated. "over" is also
 * ordinary speech ("until the concert is over"), so it only sends once Jev says you're done.
 */
const DEFAULT_SEND = 'over';

/**
 * Listens for the send word where the live text ends with something else (ChatSession.listenAgain),
 * with the send words as its hint. Fixed, whatever model writes your texts: with that hint
 * gpt-transcribe wrote an "over" where there was only a mumble.
 */
const LISTENS = 'microsoft/mai-transcribe-2.5';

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
 * one of these don't belong in the message once the send word was heard in the sound (extraWords).
 */
const HEARD_AS = { over: ['or', 'hold on', 'ova', 'ober', 'offer', 'oliver'] };

/**
 * What "over" sounds like in other spellings, also in other alphabets: a live service that guesses the
 * language of a single word writes it in that language's letters ("Ова", "オーバー", "ओवर"). An o or a,
 * then v, b or f, then a vowel or r. Hums and a yes come out in other letters as well ("ممم", "はい"):
 * they sound different and stay in the message. Without accents and vowel signs (soundsLike).
 */
const SOUNDS = {
  over: new RegExp(
    '^(?:' +
      [
        'h?(?:o|ou|oh|au)[vb]+[aeou][hr]?', // ova, ovar, ouver, oba
        '[оа]у?[вбф]+[аеэо]р?', // Cyrillic
        '[οω]υ?(?:β|φ|μπ)+[αε]ρ?', // Greek
        '[אעה]ו+[בפו][אה]?ר?', // Hebrew
        '[اأآع]و+[فڤبپو][اهة]?ر?', // Arabic, Persian, Urdu
        '[अआऒओऔ][वबभफ][रॼ]?', // Devanagari, and the other scripts of India (toDevanagari)
        'โอเ?[วบฟ][อา]*ร?', // Thai
        '[オお][ーウう]*(?:ヴ[ァア]?|ファ|[バばワわ])[ーァアあ]*', // Japanese
        '[오어]우?[버바벌]', // Korean
        'ო[ვბფ][ეა]რ?', // Georgian
        '[օո]ւ?[վբֆ][եէա]ր?', // Armenian
      ].join('|') +
      ')$',
    'u',
  ),
};

/** The scripts of India have their letters in the same order, 128 apart. */
const toDevanagari = (s) => s.replace(/[\u0980-\u0d7f]/g, (c) => String.fromCharCode(0x900 + (c.charCodeAt(0) & 0x7f)));

/** The text's last word when it sounds like one of the send words, as it stands there in lower case; otherwise null. */
function soundsLike(text, wordList) {
  const last = /([\p{L}\p{M}\p{N}]+)[^\p{L}\p{M}\p{N}]*$/u.exec(String(text == null ? '' : text).normalize('NFC'));
  if (!last) return null;
  const word = last[1].toLowerCase(),
    bare = toDevanagari(/[ぁ-ヿ가-힣]/.test(word) ? word : normalizeMarks(word));
  return wordList.some((w) => SOUNDS[normalize(w)] && SOUNDS[normalize(w)].test(bare)) ? word : null;
}

/** Without accents and vowel signs. */
const normalizeMarks = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').normalize('NFC');

/** The send words and how each may come out of the speech model, but for those only their sound tells (soundsLike). */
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
    const sound = soundsLike(t, wordList);
    t = endsWith(t, sound ? [...all, sound] : all);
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
  const word = sendCandidates(wordList).map(normalize).find((w) => endsWith(text, [w]) !== null) || soundsLike(text, wordList);
  if (!word) return null;
  const t = String(text).trim();
  let before = endsWith(t, [word]);
  const apart = SENTENCE_END.test(before) || /^\s*[,;:–—-]/.test(t.slice(before.length));
  for (let b = endsWith(before, [word]); b !== null && SENTENCE_END.test(b); b = endsWith(b, [word])) before = b;
  return { word, before, apart };
}

const SENTENCE_END = /[.?!…]$/;

/**
 * How many words at the end of the text are what the live text wrote for the send word. heard: how
 * the accurate model wrote the last seconds of the same sound, with the send word at its end. They
 * are a known mishearing, and the text without them ends as heard does before the send word (at most
 * one word may differ). Otherwise 0: better a word too many than one of yours lost.
 */
function extraWords(text, heard, wordList) {
  const m = misheard(text, wordList);
  if (!m) return 0;
  let before = endsWith(heard, wordList);
  for (let b = endsWith(before, wordList); b !== null && (!b || SENTENCE_END.test(b)); b = endsWith(b, wordList)) before = b;
  const known = split(before).slice(-COMPARED),
    all = split(text),
    without = split(m.before),
    extra = all.length - without.length;
  if (!known.length) return m.apart || !m.before ? extra : 0;
  const off = (said) => distance(known, said.slice(-known.length));
  return off(without) <= 1 && off(without) < off(all) ? extra : 0;
}

const COMPARED = 4;

const split = (text) => normalize(text).split(' ').filter(Boolean);

/** How many words have to be changed, added or taken away to get from one to the other. */
function distance(a, b) {
  let row = b.map((_, j) => j + 1);
  row.unshift(0);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length];
}

/** The last n words of the text, as endsWith compares them. */
const lastWords = (text, n) => (n ? split(text).slice(-n).join(' ') : '');

/** The text without its last n words, and without the punctuation left before them. */
function cut(text, n) {
  if (!n) return text.trim();
  let t = text.replace(/[^\p{L}\p{M}\p{N}]+$/u, '');
  for (let i = 0; i < n; i++) {
    t = t.replace(/[\p{L}\p{M}\p{N}'’`]+$/u, '');
    if (i < n - 1) t = t.replace(/[^\p{L}\p{M}\p{N}]+$/u, '');
  }
  return t.replace(/[\s,;:–—-]+$/, '').trim();
}

module.exports = {
  SEND_WORDS,
  VOICE,
  VOICE_WAIT_MS,
  DEFAULT_SEND,
  LISTENS,
  DEFAULT_VOICE_WAIT_MS,
  HEARD_AS,
  words,
  voiceWaitMs,
  list,
  normalize,
  endsWith,
  endings,
  sendCandidates,
  soundsLike,
  onlySendWords,
  misheard,
  extraWords,
  lastWords,
  cut,
};
