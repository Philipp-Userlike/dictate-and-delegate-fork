'use strict';
// Port of Markdown.java: an assistant's answer as it's meant: bold, headings, lists, code and links
// instead of their signs. What isn't known stays as it was written. A window draws shown().

/** The kinds of a line: TEXT, HEADING, ITEM, QUOTE, CODE, ROW, RULE. */
const HEADING = /^#{1,6}\s+(.*?)\s*#*$/,
  ITEM = /^(\s*)(?:([-*+•])|(\d{1,3})[.)])\s+(.*)$/,
  QUOTE = /^\s{0,3}>\s?(.*)$/,
  RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/,
  FENCE = /^\s*(```|~~~).*$/,
  ROW = /^\s*\|.*\|\s*$/,
  BETWEEN = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const INLINE =
  /`([^`\n]+)`|!?\[([^\]\n]*)\]\((\S+?)(?:\s+"[^"]*")?\)|<(https?:\/\/[^>\s]+)>|(https?:\/\/[^\s<>]*[^\s<>.,;:!?)\]'"*_])|(?<!\\)\*\*(?=\S)(.+?)(?<=\S)\*\*|(?<![\w_])__(?=\S)(.+?)(?<=\S)__(?![\w_])|~~(?=\S)(.+?)(?<=\S)~~|(?<![*\w\\])\*(?=[^\s*])(.+?)(?<=[^\s*])\*(?![*\w])|(?<![\w_\\])_(?=[^\s_])(.+?)(?<=[^\s_])_(?![\w_])/g;

/** [{ kind, mark, depth, text }]. mark: a list item's "•" or "3."; depth: how far in it is. */
function lines(text) {
  const out = [];
  const add = (kind, t, mark = '', depth = 0) => out.push({ kind, mark, depth, text: t });
  let code = false;
  for (const l of String(text).trim().split(/\r?\n/)) {
    if (FENCE.test(l)) {
      code = !code;
      continue;
    }
    let m;
    if (code) add('CODE', l);
    else if (RULE.test(l)) add('RULE', '');
    else if ((m = HEADING.exec(l))) add('HEADING', m[1]);
    else if ((m = ITEM.exec(l))) add('ITEM', m[4], m[3] === undefined ? '•' : m[3] + '.', Math.min(4, Math.trunc(m[1].replace(/\t/g, '  ').length / 2)));
    else if ((m = QUOTE.exec(l))) add('QUOTE', m[1]);
    else if (ROW.test(l)) {
      if (BETWEEN.test(l)) continue;
      add('ROW', l.trim().slice(1, -1).trim().replace(/\s*(?<!\\)\|\s*/g, '  ·  '));
    } else add('TEXT', l);
  }
  return out;
}

/** A line's stretches, [{ text, bold, italic, code, gone, link }]: its styles' signs taken away. link "" none. */
function runs(text) {
  const out = [];
  into(text, { bold: false, italic: false, gone: false, link: '' }, out);
  return out;
}

function into(text, style, out) {
  let at = 0;
  const run = (t, more = {}) => out.push({ text: t, bold: style.bold, italic: style.italic, code: false, gone: style.gone, link: style.link, ...more });
  for (const m of text.matchAll(INLINE)) {
    if (m.index > at) run(bare(text.substring(at, m.index)));
    at = m.index + m[0].length;
    const url = m[4] !== undefined ? m[4] : m[5];
    if (m[1] !== undefined) run(m[1], { code: true });
    else if (m[3] !== undefined) into(m[2] === '' ? m[3] : m[2], { ...style, link: web(m[3]) ? m[3] : '' }, out);
    else if (url !== undefined) run(url, { link: style.link || url });
    else if (m[6] !== undefined || m[7] !== undefined) into(m[6] !== undefined ? m[6] : m[7], { ...style, bold: true }, out);
    else if (m[8] !== undefined) into(m[8], { ...style, gone: true }, out);
    else into(m[9] !== undefined ? m[9] : m[10], { ...style, italic: true }, out);
  }
  if (at < text.length) run(bare(text.substring(at)));
}

/** Only pages are opened from an answer. */
const web = (url) => /^https?:\/\//i.test(url);

const bare = (s) => s.replace(/\\([\\`*_{}[\]()#+.!|>~-])/g, '$1');

/** Without any signs, as it's read aloud. */
function plain(text) {
  const out = [];
  for (const l of lines(text)) {
    if (l.kind === 'RULE') continue;
    const words = l.kind === 'CODE' ? l.text : runs(l.text).map((r) => r.text).join('');
    // As in Java, a blank first line adds nothing: only what follows words begins a new line.
    out.push((l.kind === 'ITEM' && l.mark !== '•' ? l.mark + ' ' : '') + words);
  }
  while (out.length && !out[0]) out.shift();
  return out.join('\n').trim();
}

const BLOCK = /^(#{1,6}\s|[-*+•]\s|\d{1,3}[.)]\s|>\s|\||```|~~~)/,
  TITLE = /(?:^|\n)(#{1,6}\s[^\n]*|\*\*[^\n*]+\*\*)$/;

/** An answer comes in pieces, cut at sentences: the next one goes on in the line, unless it begins a line of its own. */
function join(a, b) {
  if (!a.trim() || !b.trim()) return a + b;
  if (a.endsWith('\n') || b.startsWith('\n')) return a + b;
  if (BLOCK.test(b) || TITLE.test(a.trimEnd())) return a.trimEnd() + '\n' + b;
  return a.trimEnd() + ' ' + b.trimStart();
}

/**
 * What a window draws, line by line: [{ kind, mark, depth, gap, runs }]. Blank lines are gone; gap
 * says that one stood before (half a line of space between paragraphs).
 */
function shown(text) {
  const out = [];
  let gap = false;
  for (const l of lines(text)) {
    if (l.kind === 'TEXT' && !l.text.trim()) {
      gap = out.length > 0;
      continue;
    }
    const plainRun = { text: l.text, bold: false, italic: false, code: true, gone: false, link: '' };
    out.push({ kind: l.kind, mark: l.mark, depth: l.depth, gap, runs: l.kind === 'RULE' ? [] : l.kind === 'CODE' ? [plainRun] : runs(l.text) });
    gap = false;
  }
  return out;
}

module.exports = { lines, runs, plain, join, shown };
