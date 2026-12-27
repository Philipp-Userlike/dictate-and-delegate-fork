'use strict';
// Port of Assistants.java. The assistants: up to two, each behind its own link (link.js). The second's
// settings and vault entries carry the prefix "a2.". Each has the name it gives itself, or one the
// user picks, and a colour. Nothing is routed by what was said: the user picks the assistant.

const { tr } = require('./util');

const COUNT = 2;

/** Settings, per assistant (key): its name. */
const NAME = 'assistantName';

/** The name of a setting or vault entry for an assistant: the first's as it always was. */
const key = (assistant, name) => (assistant === 0 ? name : 'a' + (assistant + 1) + '.' + name);

/** Each assistant's colour on light screens, and on dark ones. */
const COLOR = ['#0b7a5e', '#5b47c7'],
  BRIGHT = ['#28b89a', '#9d8cf5'];

const clamp = (assistant) => Math.max(0, Math.min(COUNT - 1, assistant));

const color = (assistant) => COLOR[clamp(assistant)];

const defaultName = (assistant) => (assistant === 0 ? tr('your assistant') : tr('your second assistant'));

const link = () => require('./link'); // Lazily: link.js names the assistant in what it says.

function name(ctx, assistant) {
  return String(ctx.prefs.get(key(assistant, NAME), '')).trim() || String(link().named(ctx, assistant)).trim() || defaultName(assistant);
}

const all = () => Array.from({ length: COUNT }, (_, a) => a);

/** Every assistant's name, in order. */
const names = (ctx) => all().map((a) => name(ctx, a));

function setName(ctx, assistant, text) {
  ctx.prefs.set(key(assistant, NAME), text.trim());
}

/** The assistants with a link, in order. */
const ready = (ctx) => all().filter((a) => link().ready(ctx, a));

/** Settings from before links, per assistant: the chat it was. All that is left of it: you had one. */
const BEFORE_LINKS = 'chiefId';
/** A link was connected since, or you go on without an assistant: nothing about a new link is said any more. */
const LINK_SETTLED = 'linkSettled';

/** You had this assistant before the app went over to links, and it has none yet. */
function needsLink(ctx, assistant) {
  return !!ctx.prefs.get(key(assistant, BEFORE_LINKS), '') && ctx.prefs.get(key(assistant, LINK_SETTLED), false) !== true && !link().ready(ctx, assistant);
}

/** It has a link now, or you go on without it. */
function linkSettled(ctx, assistant) {
  ctx.prefs.set(key(assistant, LINK_SETTLED), true);
}

/** The assistants whose buttons are there: also those that need a new link, so pressing one says so. */
const offered = (ctx) => all().filter((a) => link().ready(ctx, a) || needsLink(ctx, a));

/** More than one assistant is set up: notes and the panel name them. */
const several = (ctx) => ready(ctx).length > 1;

/** The assistant a note went to (or goes to): its "assistant" field, the first for older notes. */
const of = (note) => clamp(Math.trunc(Number(note.assistant)) || 0);

module.exports = { COUNT, all, NAME, COLOR, BRIGHT, BEFORE_LINKS, LINK_SETTLED, key, color, clamp, defaultName, name, names, setName, ready, needsLink, linkSettled, offered, several, of };
