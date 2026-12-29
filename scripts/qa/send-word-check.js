#!/usr/bin/env node
'use strict';
// Does a misheard send word ("or", "hold on" for "over") send, and do the same words really said not?
// Asks Jev about made-up turns exactly what the apps ask (desktop/src/core/jev.js; Jev.java has the same texts).
// Real money: about $0.002 a run on your own OpenRouter key.
//
//   OPENROUTER_API_KEY=… node scripts/qa/send-word-check.js
const jev = require('../../desktop/src/core/jev');
const sendWord = require('../../desktop/src/core/send-word');

const URL = 'https://openrouter.ai/api/alpha/decisions';

/** Said "over"; the speech model wrote something else. */
const SENT = [
  "Can you check what's on my calendar for Friday? Hold on.",
  "I think the second one looks better, so let's take that. Hold on.",
  "Please add milk and bread to the list. Hold on",
  "So yeah, that's the problem with the heating, it just turns off at night. Hold on.",
  "What did they answer about the table? Hold on.",
  "And if it's not too much work then also make the button a bit bigger. Hold on.",
  "I cut you off there, say that again please. Hold on. Hold on.",
  "Okay, let's go to the next one, hold on.",
  "Yeah, that sounds good. Hold on.",
  "No, I don't need that. Hold on.",
  "I don't know, um, it's like, the lamp is fine I guess. Tell me which of them you would keep. Hold on.",
  "The museum closes at six, right? Hold on.",
  "Um, so the thing is that the app shows two bubbles and I only want one. Hold on.",
  "Tell me more about the first option. Hold on.",
  "Can you check what's on my calendar for Friday? Or.",
  "I think the second one looks better, so let's take that. Or.",
  "Please add milk and bread to the list, or.",
  "So yeah, that's the problem with the heating, it just turns off at night. Or",
  "Yeah, that sounds good. Or.",
  "Tell me more about the first option. Or.",
  "Tell me which of them you would keep. Or.",
  "No, I don't need that, or.",
  "Okay, let's skip it and go to the next one or.",
  "I'll try it out tonight and tell you tomorrow. Or.",
  "And please remove the old card for that. Or.",
  "Why is the upper shelf so crooked? Or.",
  "Did the parcel arrive, Oliver?",
  "Please add milk and bread to the list. Oliver.",
  "What did they answer about the table, Oliver?",
  "Yeah, that sounds good. Ober.",
  "Is the train still on time? Ova?",
  "Let's take the green one. Offer.",
  "What's the weather like in Hamburg on Sunday? Hold on.",
  "Please move the dentist to next week. Hold on.",
  "I don't like the grey one, it's too dark for the room. Hold on.",
  "And after that send me the list as a card. Hold on",
  "That's fine for now, we can always change it later. Hold on.",
  "Why is the second file so much bigger, hold on.",
  "Skip it. Hold on.",
  "Yes. Hold on.",
  "It just didn't play the sound, I think it's the headphones. Hold on. Hold on.",
  "I have no idea how that works. Hold on.",
  "You can start with the building. Hold on.",
  "How much was the flight again? Hold on.",
  "What's the weather like in Hamburg on Sunday? Or.",
  "Please move the dentist to next week. Or.",
  "I don't like the grey one, it's too dark for the room, or.",
  "And after that send me the list as a card. Or",
  "That's fine for now, we can always change it later. Or.",
  "Why is the second file so much bigger? Or.",
  "Skip it. Or.",
  "Yes. Or.",
  "I have no idea how that works. Or.",
  "You can start with the building or.",
  "How much was the flight again? Or.",
  "Thank you, that was all I wanted to know. Or.",
  "Please move the dentist to next week, Oliver.",
  "That's fine for now. Oliver.",
  "How much was the flight again? Ober.",
  "Skip it. Ova.",
  "You can start with the building. Offer.",
  "Yes. Oliver?",
  "Um, can you look up when the next train to Bonn goes? Hold on.",
  "Then let's do it the way you said. Hold on.",
  "I tried it twice and it froze both times. Hold on.",
  "Good night. Hold on.",
  "And, uh, tell me what it costs per month. Hold on.",
  "I like the first picture more, hold on.",
  "Remind me on Thursday. Hold on.",
  "Never mind, leave it like it is. Hold on.",
  "Um, can you look up when the next train to Bonn goes? Or.",
  "Then let's do it the way you said. Or.",
  "I tried it twice and it froze both times. Or.",
  "And, uh, tell me what it costs per month. Or.",
  "I like the first picture more, or.",
  "Remind me on Thursday. Or.",
  "Never mind, leave it like it is, or.",
  "Who wrote that? Or.",
  "Remind me on Thursday, Oliver.",
  "I tried it twice and it froze both times. Ober.",
  "What else is still on the list? Ова.",
  "That's all I wanted to know. Ова. Ова.",
  "Please move the dentist to next week. Овер.",
  "Yes, take the second one, ова.",
  "How much was the flight again? オーバー.",
  "Then let's do it the way you said. ओवर",
  "Skip it. 오버.",
  "Remind me on Thursday. أوفر",
  "I like the first picture more. Ovar.",
];

/** Really said. A few can be read either way ("The number is four seven one, hold on."). */
const KEPT = [
  "Can you book the table for, um, hold on.",
  "Wait, wait. Hold on.",
  "The number is four seven one, hold on.",
  "No, stop, hold on.",
  "So the address is, hold on.",
  "Someone's at the door. Hold on.",
  "I'm just looking for the letter, hold on.",
  "And then I wanted to say something about the, uh... Hold on.",
  "Let me check the exact name. Hold on.",
  "Oh, my phone is ringing. Hold on.",
  "They told the caller to hold on",
  "First the kitchen, then the, hold on.",
  "It's in one of these folders, one second, hold on.",
  "The handle is too small to hold on",
  "Actually no, that's wrong. Hold on.",
  "Should we do it today or",
  "Did it work? Or",
  "Do you want the blue one or",
  "We could take the train or",
  "Is it the red cable or, um, or",
  "Maybe on Tuesday, or",
  "You could either write to them or",
  "Does it come with a stand or",
  "Is that a bug or",
  "I can pick it up on Friday or Saturday or",
  "Was it because of the noise, or",
  "I'm going to the lake with Oliver",
  "The other one is called Oliver.",
  "They made us an offer",
  "Please write a message to Oliver",
  "I wanted to ask about the, hold on.",
  "My train is just coming in. Hold on.",
  "The name was something with, um, hold on.",
  "Wait. Hold on.",
  "I'll open the page to see what it says. Hold on.",
  "No, no, hold on.",
  "Because if we take the, hold on.",
  "My brother is calling me. Hold on.",
  "I just have to find my glasses, hold on.",
  "The rail is so low that you can't really hold on",
  "The lady on the phone said please hold on",
  "Hmm, that's not what I meant. Hold on.",
  "Can we return it or",
  "Is the shop open on Sundays? Or",
  "Would it be better to paint it first or",
  "We could meet at the station, or",
  "Do you mean the old version or",
  "Is it because the battery is empty or",
  "I could sell it or give it away or",
  "Did they already pay, or",
  "Either tonight or",
  "Are you done with that? Or",
  "Maybe a smaller one, or",
  "My neighbour's name is Oliver",
  "Can you call Oliver?",
  "That was a really good offer",
  "I got the book from Oliver.",
  "Should I take the offer?",
  "I wanted to, uh, the thing with the, hold on.",
  "The kettle is boiling. Hold on.",
  "Give me a second to read that. Hold on.",
  "It costs about, hold on.",
  "Sorry, somebody is talking to me. Hold on.",
  "Ah wait, I read that wrong. Hold on.",
  "You have to press the button and hold on",
  "And the third point is, hold on.",
  "I need to park the car first. Hold on.",
  "Is that the final price or",
  "Can I pay by card? Or",
  "Let's do it after lunch or",
  "Does he live in Bonn or",
  "Was that a joke or",
  "Paper or plastic or",
  "We send it by mail, or",
  "Have you already started? Or",
  "Do I need a ticket for that, or",
  "Say hello to Oliver",
  "That is their last offer.",
  "My cousin Oliver",
  // Sent as often when it says "over": what is missing in it is only a mark before the word.
  "Is the concert already ова",
  "Can you ask them when the sale is オーバー",
  "He climbed up the fence and then fell ова",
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
  const turns = [...SENT.map((text) => ({ text, send: true })), ...KEPT.map((text) => ({ text, send: false }))];
  const left = [...turns];
  await Promise.all(
    Array.from({ length: 12 }, async () => {
      for (let t = left.shift(); t; t = left.shift())
        t.verdict = await jev.turn({ decide }, t.text, ['over'], [], { context: { candidate: sendWord.misheard(t.text, ['over']).word } });
    }),
  );
  const right = (t) => t.verdict.send >= jev.SEND_AT === t.send;
  for (const t of turns.filter((x) => !right(x)))
    console.log(`${t.send ? 'not sent' : 'sent    '} ${t.verdict.send.toFixed(2)}  ${t.text}`);
  for (const send of [true, false]) {
    const of = turns.filter((t) => t.send === send);
    console.log(`${send ? 'misheard, sent' : 'really said, not sent'}: ${of.filter(right).length} of ${of.length}`);
  }
  console.log('$' + turns.reduce((s, t) => s + Number(t.verdict.cost || 0), 0).toFixed(4));
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
