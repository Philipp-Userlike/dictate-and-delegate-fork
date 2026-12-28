'use strict';
// Jev, TypeSafe's decision model through OpenRouter (POST /api/alpha/decisions). After a dictation,
// when there are templates, it says which one the dictation names, so a tapped ✨ Refine uses it;
// in hands-free calls it says whether the turn is done. Nothing starts by itself after a dictation:
// you choose Insert, Refine or Send on the panel. Jev never sees question names, so the
// instructions and criteria carry all the meaning. The texts are the Android app's (Jev.java).

const { format } = require('./util');
const openrouter = require('./openrouter');
const sendWord = require('./send-word');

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

// ------------------------------------------------------------------ hands-free: is the turn done?

/**
 * The hands-free question: where the speaker is at a pause, one choice with its reason. The send
 * word is judged from its context, not by rules on its spelling or punctuation, which change with
 * the speech model. The examples are made up, so a test set from real calls
 * (scripts/qa/turn-eval.js) measures how this generalizes.
 */
const TURN =
  "The speaker talks to their AI assistant on a hands-free phone call. This is everything" +
  " they've said in this turn so far, and they just paused. Which describes where they are?";

/** The same, when the last word may be a send word: what's known about it. */
const TURN_WITH_WORD =
  TURN +
  ' They send a turn by saying a send word ("send_words") as the very last word; the speech model may' +
  ' write it oddly ("or", "Ova", any punctuation). "send_word_at_end" is that last word,' +
  ' "pause_before_ms" the silence before it and "quiet_after_ms" the silence since (null: unknown).';

/** The choices, in this order: the first ones mean the turn is done. */
const TURN_CHOICES = ['over', 'question', 'request', 'end', 'unfinished', 'more'];

function quoted(words, fallback) {
  const s = [];
  for (const w of words || []) if (w.trim() !== '') s.push('"' + w.trim() + '"');
  return s.length === 0 ? fallback : s.join(', ');
}

function turnCriterion(choice, sendWords, endWords) {
  switch (choice) {
    case 'over':
      return (
        'Ends with a cue that this turn is finished and can go: ' +
        quoted(sendWords, '"over"') +
        ' (also mis-heard, like "…ship it on Monday, or." or "…still there, Ova?"), "send it", "go ahead",' +
        ' "that\'s it", "that\'s all". The speaker says it on purpose to send, so it counts even when what' +
        ' came before rambles or trails off ("Well, over."). Said twice or more ("Over. Over.") it\'s' +
        ' emphasis: they\'re surely done.'
      );
    case 'question':
      return 'Has fully asked a question and is now waiting for the answer.';
    case 'request':
      return 'Has said a complete request, instruction or statement and is clearly finished with it.';
    case 'end':
      return 'Wants to end the whole call: ' + quoted(endWords, '"end the call"') + ', "hang up", "bye", "talk later".';
    case 'unfinished':
      return (
        'Stopped in the middle of a sentence or thought: the last sentence is cut off. Also when its last' +
        ' word looks like a send word but belongs to an unfinished phrase whose next words are missing' +
        ' ("…then we hand over", "…we have authority over", "…I keep saying over", "…do it today or").'
      );
    default:
      return (
        'Is still thinking aloud, listing, or has announced more to come ("and also", "first",' +
        ' "wait", "let me think").'
      );
  }
}

/**
 * Asked instead when the turn ends only with how the send word may be misheard: was it the send word?
 * The turn question isn't asked as well: with it, Jev took no "or" or "hold on" for the send word. A
 * real "or" and a real "hold on" break off in different ways, so "or" has its own question.
 * scripts/qa/send-word-check.js measures both on made-up turns.
 */
const LAST_OR =
  'The speaker talks to their AI assistant on a hands-free call. They end every message by saying "over",' +
  ' and the speech model often writes that "over" as "or". "said" ends with "or", and then it was quiet.' +
  ' Did they say "over" there, or were they about to name another possibility?';
const OR_CRITERIA = {
  send_word:
    'It was "over": the last sentence before it is finished, and no other possibility is missing from it.' +
    ' Remarks, instructions, answers and open questions (what, why, how, when) end like this' +
    ' ("I\'ll try it later. Or.", "That sounds good, or.", "Who left the light on? Or.").',
  own_word:
    'They were about to name another possibility and broke off: the last sentence before the "or" is a' +
    ' yes-or-no question or offers something to choose from ("Should we go today or", "Is it broken? Or",' +
    ' "Maybe at six, or", "On Monday or on Tuesday or").',
};
const LAST_WORD =
  'The speaker talks to their AI assistant on a hands-free call and ends every message by saying "over".' +
  ' The speech model often writes that "over" as something else. "before" is what they said, "last_word"' +
  ' what the speech model wrote for the very last thing they said. Judge "before" together with' +
  ' "last_word": which is it?';
const WORD_CRITERIA = {
  send_word:
    '"before" is a finished message by itself: a question, a request, an answer or a remark that lacks' +
    ' nothing, and "last_word" makes no sense as a part of it. It is their "over" ("Put it on the list."' +
    ' + "hold on", "What did they answer?" + "hold on", "That sounds good" + "Oliver").',
  own_word:
    '"last_word" belongs to the sentence in "before", which needs it ("I\'m meeting" + "Oliver", "She told' +
    ' me to" + "hold on", "They made us an" + "offer").',
  busy:
    'The speaker stops for a moment and hasn\'t finished: "before" is cut off in the middle ("Book it for,' +
    ' um"), says that something is happening around them or that they are about to look for, fetch or check' +
    ' something themselves ("Someone\'s at the door", "I\'ll look at the letter"), takes back what they just' +
    ' said ("No, that\'s not right"), or only tells the assistant to wait or stop ("Wait", "Stop").',
};

/** At this probability a send word counts as one. */
const SEND_AT = 0.6;

/** The most a verdict says for sending below that: under SEND_AT, so it never sends. */
const NOT_SENT = 0.5;

/** The end of what was said is enough to judge it, and keeps the request small. */
const SAID_CHARS = 1500;

/** The request when the turn ends with heard, a send word only as it may be misheard (sendWord.misheard). */
function misheardBody(said, heard) {
  const or = heard.word === 'or';
  return {
    model: MODEL,
    state: or ? { said: end(said) } : { before: end(heard.before), last_word: heard.word },
    questions: { last_word: { type: 'choice', instructions: or ? LAST_OR : LAST_WORD, criteria: or ? OR_CRITERIA : WORD_CRITERIA } },
  };
}

function end(text) {
  const t = String(text);
  return t.length > SAID_CHARS ? '…' + t.slice(-SAID_CHARS) : t;
}

/**
 * context: { candidate (the send-word candidate at the very end, "" none), pauseBeforeMs,
 * quietAfterMs (null unknown) }.
 */
function turnBody(said, sendWords, endWords, context = {}) {
  const criteria = {};
  for (const c of TURN_CHOICES) criteria[c] = turnCriterion(c, sendWords, endWords);
  const state = { said: end(said) };
  // The send-word fields go in only when there is a candidate. Sent empty, they made Jev pick
  // "over" for turns without a send word (4 of 6 such pauses in the test set were sent).
  if (context.candidate) {
    state.send_words = sendWords && sendWords.length ? sendWords : ['over'];
    state.send_word_at_end = context.candidate;
    state.pause_before_ms = context.pauseBeforeMs == null ? null : Math.round(context.pauseBeforeMs);
    state.quiet_after_ms = context.quietAfterMs == null ? null : Math.round(context.quietAfterMs);
  }
  const questions = { turn: { type: 'choice', instructions: context.candidate ? TURN_WITH_WORD : TURN, criteria } };
  return { model: MODEL, state, questions };
}

/**
 * The answer to misheardBody as a turnVerdict: "over" and done when it was the send word, else what
 * the speaker is at ("unfinished": their own word, "more": they stopped for a moment).
 */
function misheardVerdict(response) {
  const answers = obj(response && response.answers);
  const last = answers ? obj(answers.last_word) : null;
  if (!last) throw new Error('Jev gave no answer');
  const p = obj(last.probabilities);
  const word = p ? optDouble(p, 'send_word', 0) : last.choice === 'send_word' ? optDouble(last, 'confidence', 1) : 0;
  const cost = openrouter.cost(response);
  if (word >= SEND_AT) return { choice: 'over', send: Math.min(1, word), end: 0, cost };
  return { choice: last.choice === 'busy' ? 'more' : 'unfinished', send: Math.min(NOT_SENT, word), end: 0, cost };
}

/** org.json's optDouble: a number, or a numeric string; else the fallback. */
function optDouble(o, key, fallback) {
  const v = o[key];
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))) return Number(v);
  return fallback;
}

/**
 * Jev's answer: { choice, send, end, cost }: its choice, the probability the turn is done (over,
 * question and request together) and that the call should end (HandsFreeSession.Verdict).
 */
function turnVerdict(response) {
  const answers = obj(response && response.answers);
  const turn = answers ? obj(answers.turn) : null;
  if (!turn) throw new Error('Jev gave no answer');
  const p = obj(turn.probabilities);
  const choice = turn.choice === undefined || turn.choice === null ? '' : String(turn.choice);
  let send, end;
  if (p) {
    send = optDouble(p, 'over', 0) + optDouble(p, 'question', 0) + optDouble(p, 'request', 0);
    end = optDouble(p, 'end', 0);
  } else {
    // Only the choice: as sure as it says.
    const c = optDouble(turn, 'confidence', 1);
    send = choice === 'over' || choice === 'question' || choice === 'request' ? c : 0;
    end = choice === 'end' ? c : 0;
  }
  return { choice, send: Math.min(1, send), end, cost: openrouter.cost(response) };
}

/**
 * Hands-free: asks Jev whether the turn is done; rejects when it fails or is slower than
 * TIMEOUT_MS. openRouter: an OpenRouter client.
 */
async function turn(openRouter, said, sendWords, endWords, { timeoutMs = TIMEOUT_MS, context = {} } = {}) {
  const heard = context.candidate ? sendWord.misheard(said, sendWords && sendWords.length ? sendWords : ['over']) : null;
  if (heard) return misheardVerdict(await openRouter.decide(misheardBody(said, heard), timeoutMs));
  return turnVerdict(await openRouter.decide(turnBody(said, sendWords, endWords, context), timeoutMs));
}

/**
 * The hands-free session's judge, as HandsFreeService builds it: judge(said) → Promise<{choice,
 * send, end, cost}>. The session asks it at each longer pause and, in the background, on a send or
 * end phrase ("over and out"): the phrase check is the same question, so the same judge. onCost
 * gets each known cost (the service adds it to the call's total).
 */
function makeJudge({ openRouter, sendWords, endWords, onCost, timeoutMs = TIMEOUT_MS }) {
  return async (said) => {
    const v = await turn(openRouter, said, sendWords, endWords, { timeoutMs });
    if (v.cost !== null && onCost) onCost(v.cost);
    return v;
  };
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
  TURN,
  TURN_WITH_WORD,
  TURN_CHOICES,
  body,
  parse,
  turnCriterion,
  turnBody,
  turnVerdict,
  LAST_OR,
  OR_CRITERIA,
  LAST_WORD,
  WORD_CRITERIA,
  SEND_AT,
  misheardBody,
  misheardVerdict,
  turn,
  makeJudge,
  ask,
};
