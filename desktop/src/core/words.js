'use strict';
// Port of Words.java: counting and comparing spoken words.

/** Lowercase words without punctuation. */
function of(text) {
  return String(text == null ? '' : text)
    .toLowerCase()
    .replace(/’/g, "'")
    .split(/[^\p{L}\p{M}\p{N}'-]+/u)
    .filter((w) => w && w !== '-' && w !== "'");
}

/** Is this the beginning of what was there, with nothing changed but its end taken away? */
function begins(was, now) {
  const a = of(was),
    b = of(now);
  if (!b.length || b.length > a.length) return false;
  const last = b.length - 1;
  for (let i = 0; i < last; i++) if (a[i] !== b[i]) return false;
  // Its last word may be half there again.
  return a[last] === b[last] ? b.length < a.length : a[last].startsWith(b[last]);
}

/** Does it say all of what was there, and perhaps more? Its last word may have been half there. */
function goesOn(was, now) {
  const a = of(was),
    b = of(now);
  if (!a.length || b.length < a.length) return false;
  const last = a.length - 1;
  for (let i = 0; i < last; i++) if (a[i] !== b[i]) return false;
  return b[last].startsWith(a[last]);
}

/** Words longer than one letter. In scripts without spaces, two characters count as a word. */
function real(text) {
  let n = 0;
  for (const w of of(text)) {
    if (/[\p{Ideographic}\u3040-\u30ff]/u.test(w)) n += Math.trunc((w.length + 1) / 2);
    else if (w.length > 1) n++;
  }
  return n;
}

const REACTIONS = new Set(
  (
    'sí si ah aha ajá aja ahá mhm mmhm mmhmm mhmm mm mmm hm hmm hmmm uh uhm um umm huh uh-huh mm-hmm mhm-hmm okay ok oke okey okei ' +
    'vale claro ya yeah yes yep yup ja jaja jo joa genau achso ach so oh oh-oh eh ehm äh ähm öhm ahja ahh ohh oui ouais ' +
    "d'accord daccord evet tamam hı hıhı right sure exacto exactamente bueno vale-vale cierto verdad stimmt klar gut " +
    'sì certo esatto sim pois tak tak dobrze да ага угу так'
  ).split(/\s+/),
);

/** "Sí", "Mhm", "Okay, genau": what a listener says while someone else talks. */
function isReaction(text) {
  const w = of(text);
  return w.length > 0 && w.length <= 3 && w.every((x) => REACTIONS.has(x));
}

/**
 * What the microphone heard is what the computer is just reading aloud: most of its words are in it, and no
 * two in a row are somebody's own. The second condition is there because the computer's voice and yours can arrive mixed in one text.
 * unfinished: live text, whose last word may be half of one.
 */
function echo(heard, read, unfinished = false) {
  const h = of(heard);
  if (!h.length || !read) return false;
  const there = new Set(of(read));
  return h.filter((w) => there.has(w)).length >= 0.7 * h.length && ownInARow(h, of(read), unfinished) < 2;
}

/**
 * The most words in a row that don't come from what is read. A word comes from it if it stands next to the
 * same neighbour there, or has more than three letters and is in it. A short word alone (no, you, the) is in
 * almost every text and says nothing. Numbers and single letters are written in other words than they are heard
 * ("5.6.3", "z.B."): what stands in their place, until the next word that comes from it, isn't counted.
 */
function ownInARow(heard, read, unfinished) {
  const there = new Set(read),
    pairs = new Set(read.slice(1).map((w, i) => read[i] + ' ' + w));
  let most = 0,
    row = 0,
    excused = false;
  heard.forEach((w, i) => {
    const paired = pairs.has(heard[i - 1] + ' ' + w) || pairs.has(w + ' ' + heard[i + 1]);
    const cut = unfinished && i === heard.length - 1 && read.some((x) => x.startsWith(w));
    const its = paired || cut || (w.length > 3 && there.has(w));
    if (its) excused = false;
    else if (!row && !excused && i > 0 && writtenOtherwise(heard, i, read)) excused = true;
    row = its || excused ? 0 : row + 1;
    most = Math.max(most, row);
  });
  return most;
}

/** Whether a number or a single letter is read where this word was heard: after the same one or two words. */
function writtenOtherwise(heard, i, read) {
  return read.some((x, j) => j + 1 < read.length && x === heard[i - 1] && (i < 2 || read[j - 1] === heard[i - 2]) && (/\p{N}/u.test(read[j + 1]) || read[j + 1].length === 1));
}

/** "14:05". */
function clockTime(ms) {
  const d = new Date(ms);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

module.exports = { of, begins, goesOn, real, isReaction, echo, clockTime };
