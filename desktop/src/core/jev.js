'use strict';
// Jev, TypeSafe's decision model through OpenRouter (POST /api/alpha/decisions). After a dictation,
// when there are templates, it says which one the dictation names, so a tapped ✨ Refine uses it;
// in a recording it says whether the send word was meant to send. Nothing starts by itself after a dictation:
// you choose Insert, Refine or Send on the panel. Jev never sees question names, so the
// instructions and criteria carry all the meaning. The texts are the Android app's (Jev.java).

const { format } = require('./util');
const openrouter = require('./openrouter');

const MODEL = '~typesafe/jev-latest';
const NAME = 'Jev';

/** Slower than this and no template is used; the buttons still work. */
const TIMEOUT_MS = 3000;

const NONE = 'none';

const TEMPLATE =
  "Which of the speaker's saved templates does the dictation ask to use? The speaker names" +
  ' it, for example "use my apartment application".';
const TEMPLATE_NONE = "The dictation doesn't ask for any of the saved templates.";
const TEMPLATE_OPTION = 'The speaker asks to use their saved template "%s".';

/**
 * The request: the dictation as state, and the template question: a choice over "none" and the
 * template names. No templates (or only one called "none"): no question; then Jev isn't asked.
 */
function body(dictation, templates) {
  const questions = {};
  const options = { [NONE]: TEMPLATE_NONE };
  for (const name of templates)
    if (name.toLowerCase() !== NONE) options[name] = format(TEMPLATE_OPTION, name);
  if (Object.keys(options).length > 1)
    questions.template = { type: 'choice', instructions: TEMPLATE, criteria: options };
  return { model: MODEL, state: { dictation }, questions };
}

const obj = (v) => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v : null);

/**
 * Reads the answer; anything missing or unreadable counts as no template.
 * Returns { template, cost }: the template ("" for none), the cost (null unknown).
 */
function parse(response, templates) {
  const answers = obj(response && response.answers) || {};
  let template = '';
  const t = obj(answers.template);
  if (t) for (const name of templates) if (name === (t.choice === undefined || t.choice === null ? '' : String(t.choice))) template = name;
  return { template, cost: openrouter.cost(response) };
}

// ------------------------------------------------------------------ the send word: was it meant to send?

/**
 * Asked when what you said ends with the send word: the word that sends, or a word of the sentence?
 * Jev gets only what comes before it: a sentence that lacks nothing without the word was sent with it.
 * scripts/qa/send-word-check.js measures it on made-up sentences.
 */
const SEND_WORD =
  'The speaker talks to their AI assistant on a hands-free call. They end every message with the word' +
  ' "%s", as on a radio: it sends the message. "before" is what a speech model wrote down before their' +
  ' last word, which was "%s", and then it was quiet. Did this "%s" send the message, or was it a word' +
  ' of their sentence?';
const SEND_WORD_CRITERIA = {
  send_word:
    'It sent the message: "before" makes sense without another word. Also when it is short, rambling,' +
    ' badly transcribed or trails off, and always when it ends with a full stop or a question mark ("Put' +
    ' it on the list.", "Next one", "So yeah, I guess that is, um", "and what about the other one", "you' +
    ' can post it").',
  own_word:
    'A word of the sentence: without "%s", "before" is broken off or means something else. Something is' +
    ' over or they ask if it is; somebody comes, falls, stays or goes over; they start, think, hand, turn' +
    ' or move something over; or they talk about the word itself ("Wait until the show is", "Do we have' +
    ' to start all", "My sister came", "It should react when I say", "Did you hear me say").',
};

/** At this probability it was the send word. */
const SEND_AT = 0.45;

/** The end of what was said is enough to judge it, and keeps the request small. */
const SAID_CHARS = 1500;

/** before: what was said without the send word at its end. */
function sendWordBody(before, word) {
  const criteria = {};
  for (const [c, text] of Object.entries(SEND_WORD_CRITERIA)) criteria[c] = text.replaceAll('%s', word);
  return {
    model: MODEL,
    state: { before: before.length > SAID_CHARS ? '…' + before.slice(-SAID_CHARS) : before },
    questions: { send_word: { type: 'choice', instructions: SEND_WORD.replaceAll('%s', word), criteria } },
  };
}

/** { send, cost }: how sure Jev is that the word was meant to send, and what asking cost (null unknown). */
function sendWordVerdict(response) {
  return { send: response.answers.send_word.probabilities.send_word, cost: openrouter.cost(response) };
}

/** Was the send word after this meant to send? Rejects when it fails or is slower than TIMEOUT_MS. */
async function meant(openRouter, before, word) {
  return sendWordVerdict(await openRouter.decide(sendWordBody(before, word), TIMEOUT_MS));
}

/** Asks Jev which template a dictation names; rejects when it fails or takes longer than TIMEOUT_MS. */
async function ask(openRouter, dictation, templates, { timeoutMs = TIMEOUT_MS } = {}) {
  const r = await openRouter.decide(body(dictation, templates), timeoutMs);
  return parse(r, templates);
}

module.exports = {
  MODEL,
  NAME,
  TIMEOUT_MS,
  NONE,
  TEMPLATE,
  TEMPLATE_NONE,
  TEMPLATE_OPTION,
  body,
  parse,
  SEND_WORD,
  SEND_WORD_CRITERIA,
  SEND_AT,
  sendWordBody,
  sendWordVerdict,
  meant,
  ask,
};
