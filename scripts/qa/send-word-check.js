#!/usr/bin/env node
'use strict';
// "over" came last: does a message go, and does a sentence that only ends with the word stay?
// Asks Jev about made-up sentences exactly what the apps ask (desktop/src/core/jev.js; Jev.java has the same texts).
// Whether the word was "over" at all is told from the sound (ChatSession.listenAgain), not here.
// Real money: about $0.002 a run on your own OpenRouter key.
//
//   OPENROUTER_API_KEY=… node scripts/qa/send-word-check.js
const jev = require('../../desktop/src/core/jev');

const URL = 'https://openrouter.ai/api/alpha/decisions';

/** What comes before an "over" that sends. */
const SENT = [
  "Can you check what's on my calendar for Friday?",
  "I think the second one looks better, so let's take that.",
  'Please add milk and bread to the list',
  "So yeah, that's the problem with the heating, it just turns off at night.",
  'What did they answer about the table?',
  "What's left for today",
  'Take the second one',
  'Yes',
  'Next one',
  'Ich glaube das passt so',
  "And then we could maybe also, I don't know",
  'Tell me more about that',
  'Why is the light still on',
  'No, not now',
  'Put the bread on the list and also the milk',
  'Schick das so raus',
  'Can you read that again',
  "I'm not sure, but probably the blue one",
  'Go on',
  'Okay cool',
  'The other one was better I think',
  'Wie wird das Wetter morgen',
  'Skip this one',
  "That's fine for me",
  'Uh, so the door, the one downstairs',
];

/** What comes before an "over" that belongs to the sentence. */
const KEPT = [
  'Did you hear that? I asked, did I say',
  'It only works when I say',
  "What happens when I don't say",
  'I waited until the concert was',
  'Das andere ist',
  'Call me when the meeting is',
  'Do we have to start all',
  "I think it's finally",
  'Can you hand the keys',
  'How often did I say',
  'Is the sale already',
  'Tell me when the game is',
  'Can you turn it',
  'Wenn das Spiel vorbei ist, dann ist es',
  'And the bridge goes',
  'The send word is',
  'Remind me once the holidays are',
  'The rain should be',
  'Could you look this',
  'At the end I always say',
  "Let's talk it",
  'Is winter finally',
  'Is that word really',
  'Wait till the ad is',
  'They won, the match is',
  'Did you just hear',
  // These make sense without the word as well. Jev takes most of them for a message.
  'My mother is coming',
  'Please move the meeting',
  'I have to do the whole thing',
  'She slept',
  'Read it',
];

async function decide(body) {
  const r = await fetch(URL, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + process.env.OPENROUTER_API_KEY, 'Content-Type': 'application/json', 'X-Title': 'Dictate & Delegate' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text);
}

async function main() {
  if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is missing');
  const turns = [...SENT.map((before) => ({ before, send: true })), ...KEPT.map((before) => ({ before, send: false }))];
  const left = [...turns];
  await Promise.all(
    Array.from({ length: 12 }, async () => {
      for (let t = left.shift(); t; t = left.shift()) t.verdict = await jev.meant({ decide }, t.before, 'over');
    }),
  );
  const right = (t) => t.verdict.send >= jev.SEND_AT === t.send;
  for (const t of turns.filter((x) => !right(x))) console.log(`${t.send ? 'not sent' : 'sent    '} ${t.verdict.send.toFixed(2)}  ${t.before} [over]`);
  for (const send of [true, false]) {
    const of = turns.filter((t) => t.send === send);
    console.log(`${send ? 'a message, sent' : 'a word of the sentence, not sent'}: ${of.filter(right).length} of ${of.length}`);
  }
  console.log('$' + turns.reduce((s, t) => s + Number(t.verdict.cost || 0), 0).toFixed(4));
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
