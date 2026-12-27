'use strict';
// Port of Problems.java. Fail loudly: a recording that wasn't written down, or a note that didn't reach
// its assistant, shows as a notification (besides the note itself) until it's resolved. The windows
// show it: ctx.problem({ id, note, title, text }), one per id, and ctx.resolved(id) (else the events
// 'problem' and 'resolved').

const { tr } = require('./util');
const assistants = require('./assistants');
const flow = require('./note-flow');

const to = (ctx, e) => assistants.name(ctx, flow.assistant(e.json));

/** note: what a click opens, "" for nothing. words: what you said, quoted below. */
function show(ctx, id, note, title, text, words = '') {
  const said = String(words).replace(/\s+/g, ' ').trim();
  if (ctx.log) ctx.log(`problem: ${title}: ${text}`);
  const what = { id, note, title, text: text + (said ? '\n“' + (said.length > 120 ? said.slice(0, 120) + '…' : said) + '”' : '') };
  if (ctx.problem) ctx.problem(what);
  else if (ctx.emit) ctx.emit('problem', what);
}

const onNote = (ctx, e, title, text) => show(ctx, e.id(), e.recordingId(), title, text, e.text());

/** It wasn't written down (why: plain words with the real error). */
function notWritten(ctx, e, why) {
  onNote(ctx, e, flow.meantForAssistant(e.json) ? tr('Not written down, not sent to %1$s', to(ctx, e)) : tr("What you said isn't written down"), why + ' ' + tr('The audio is kept: open it to retry.'));
}

/** Something from before this version couldn't become a recording; its file stays. */
const oldData = (ctx, why) => show(ctx, 'old-data', '', tr("Something of an earlier version couldn't be taken over"), why);

/** A recording of only silence: nothing was written down or sent (why: the input and its fix). */
const silent = (ctx, e, why) => onNote(ctx, e, flow.meantForAssistant(e.json) ? tr('Only silence recorded, not sent to %1$s', to(ctx, e)) : tr('Only silence recorded'), why);

/** It didn't reach its assistant, and isn't tried again by itself (or keeps failing). */
const notSent = (ctx, e, why) => onNote(ctx, e, tr('Not sent to %1$s', to(ctx, e)), why);

/** It got there, but no answer comes (why). */
const unanswered = (ctx, e, why) => onNote(ctx, e, tr('No answer from %1$s', to(ctx, e)), why);

/** A text an assistant sent can't be stored: it comes again as long as it can't. */
const textNotStored = (ctx, a, why) => show(ctx, 'text:' + a, '', tr("A text from %1$s couldn't be stored", assistants.name(ctx, a)), tr("%1$s It's fetched again.", why));

/** What a link kept to send couldn't be read when the app started. */
const linkStateLost = (ctx, a) =>
  show(ctx, 'link:' + a, '', tr('Something for %1$s may be lost', assistants.name(ctx, a)), tr("What was still on its way, in either direction, couldn't be read when the app started. Look at the last messages of your last chat in the history."));

/** The link from before this version couldn't be taken over (why); it's tried again at the next start. */
const linkNotTaken = (ctx, why) => show(ctx, 'link:0', '', tr("The link to %1$s couldn't be taken over", assistants.name(ctx, 0)), tr("%1$s It's tried again at the next start, or paste a new link under Assistants.", why));

/** Written down, meant for an assistant, but too old to go by itself: the user reads it and sends it. */
const waitsForYou = (ctx, e) =>
  onNote(ctx, e, tr('Not sent to %1$s: waits for you', to(ctx, e)), tr("%1$s, so it doesn't go by itself. Open it to read it, then Send or Don't send.", capital(flow.waitReason(e.json, Date.now()))));

const capital = (s) => s.slice(0, 1).toUpperCase() + s.slice(1);

/** Resolved (written down, sent, discarded): its notification goes. */
function clear(ctx, id) {
  if (ctx.resolved) ctx.resolved(id);
  else if (ctx.emit) ctx.emit('resolved', id);
}

module.exports = { show, notWritten, oldData, silent, notSent, unanswered, textNotStored, linkStateLost, linkNotTaken, waitsForYou, clear };
