'use strict';
// What a service says about an error is worth keeping, but it may repeat the key or what was sent to it.
// Neither belongs in a log, a report or a recording's note.

/** Keys as the services write them, whatever follows "Bearer", and any long run that looks made by chance. */
const KEY = /\bBearer\s+[^\s"',;]+|\b(?:sk|pk|rk|vck|key|xi|gsk)[-_][A-Za-z0-9_-]{8,}|\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}\b/g;

/** Without anything that may be a key. */
const keys = (text) => String(text).replace(KEY, '•••');

/** This many words in a row that were in the request, too, are taken as repeated from it. */
const RUN = 4;
const words = (text) => [...text.matchAll(/[\p{L}\p{N}']+/gu)];

/** An error answer without keys and without what it repeats of the request; still JSON if it was. */
function answer(text, sent = '') {
  let t = keys(text);
  const was = sent ? words(String(sent).replace(/[A-Za-z0-9+/=]{200,}/g, ' ').replace(/\\[nrt"\\]/g, ' ')).map((m) => m[0].toLowerCase()) : [];
  if (was.length < RUN) return t;
  const runs = new Set();
  for (let i = 0; i + RUN <= was.length; i++) runs.add(was.slice(i, i + RUN).join(' '));
  const is = words(t), hit = new Array(is.length).fill(false);
  for (let i = 0; i + RUN <= is.length; i++) {
    const last = is[i + RUN - 1], span = t.slice(is[i].index, last.index + last[0].length);
    // Across two values of the JSON it isn't a sentence.
    if (!/[^\\]"/.test(span) && runs.has(is.slice(i, i + RUN).map((m) => m[0].toLowerCase()).join(' '))) for (let k = i; k < i + RUN; k++) hit[k] = true;
  }
  for (let i = is.length - 1; i >= 0; i--) {
    if (!hit[i]) continue;
    let from = i;
    while (from > 0 && hit[from - 1] && !/[^\\]"/.test(t.slice(is[from - 1].index, is[from].index))) from--;
    t = t.slice(0, is[from].index) + '…' + t.slice(is[i].index + is[i][0].length);
    i = from;
  }
  return t;
}

module.exports = { keys, answer };
