'use strict';
// Made-up recordings, one of each kind, for pictures and tests.

const { HistoryEntry } = require('../../src/core/history-entry');
const { Chat, Item, said, english } = require('../../src/core/chat');

const id = (n) => `${String(n).repeat(8).slice(0, 8)}-1111-4111-8111-111111111111`;
const IDS = { note: id(1), mail: id(2), talk: id(3), meeting: id(4), failed: id(5), gap: id(6), old: id(7), given: id(8) };
const MIN = 60_000;

const items = (at, list) => {
  const c = new Chat();
  for (const [i, x] of list.entries()) c.add(Object.assign(new Item(), { at: at + i * 8000 }, x));
  return c;
};

function entry(of, minutesAgo, seconds, list, more = {}) {
  const created = Date.now() - minutesAgo * MIN, chat = items(created, list), e = HistoryEntry.create(of, 'microsoft/mai-transcribe-2.5', seconds), text = said(chat.items, english, false);
  Object.assign(e.json, { created, status: 'complete', chat: chat.json(), parts: 1, text, original: text, requests: 1, knownCost: '0.0004', liveCounted: true, cloudCounted: true, live: { mai: (seconds * 0.00002).toFixed(6) }, input: 'MacBook Pro Microphone' }, more);
  return e;
}

const old = (json) => new HistoryEntry({ model: 'microsoft/mai-transcribe-2', offset: 0, unpriced: 0, unconfirmed: 0, requests: 1, status: 'complete', processingMs: 2400, duration: 24, knownCost: '0.00084', raw: json.text, original: json.text, steps: [{ kind: 'speech', model: 'microsoft/mai-transcribe-2', ms: 1700, cost: '0.00082' }, { kind: 'jev', model: '~typesafe/jev-latest', ms: 400, cost: '0.00002', answer: '' }], ...json });

async function seed(ctx) {
  const now = Date.now(), save = (e) => ctx.history.save(e);
  save(entry(IDS.note, 12, 9, [{ who: 'ME', text: 'Call Jana tomorrow at ten, then send the invoice for September.' }]));
  save(entry(IDS.mail, 55, 21, [
    { who: 'ME', text: "So Mr Weber, the kitchen tap is dripping since Monday, could someone come, I'm home after five, make that a polite email please.", request: IDS.mail + '-1', handedTo: -1, sent: 'ANSWERED' },
    { who: 'ASSISTANT', number: -1, request: IDS.mail + '-1', insert: true, title: 'Email to Mr Weber', text: 'Dear Mr Weber,\n\nThe kitchen tap has been dripping since Monday. Could someone take a look this week? I am at home after 5 pm on most days.\n\nKind regards' },
    { who: 'ASSISTANT', number: -1, request: IDS.mail + '-1', text: 'Here is a short, polite version. Shall I add your phone number?' },
  ], { textCost: '0.0003', textModel: 'anthropic/claude-sonnet-5.5' }));
  save(entry(IDS.given, 150, 34, [
    { who: 'ME', text: 'Look at the bike offer I attached and tell me whether the price is fair.', request: IDS.given + '-1', handedTo: 0, sent: 'ANSWERED' },
    { who: 'ASSISTANT', number: 0, request: IDS.given + '-1', text: 'That is about **8 % above** what the same model usually costs:\n\n- new it was €899\n- used ones went for €330 to €360\n\nThe frame size fits you.', heard: 'heard' },
    { who: 'ME', text: 'And how far away is it?', request: IDS.given + '-2', handedTo: 0, sent: 'THERE' },
  ]));
  save(entry(IDS.meeting, 26 * 60, 31 * 60 + 2, [
    { who: 'ME', text: 'Good morning, shall we start with the timetable?' },
    { who: 'OTHER', number: 2, text: 'Guten Morgen. Ja, gerne. Die Lieferung kommt erst am Donnerstag.', lang: 'de', tr: 'Good morning. Yes, gladly. The delivery only comes on Thursday.', trLang: 'en' },
    { who: 'OTHER', number: 3, text: 'Dann können wir am Freitag anfangen.', lang: 'de', tr: 'Then we can start on Friday.', trLang: 'en' },
    { who: 'ME', text: 'Friday works. Who opens the door?' },
    { who: 'OTHER', number: 2, text: 'Das mache ich, um acht Uhr.', lang: 'de', tr: "I'll do that, at eight.", trLang: 'en' },
  ], { live: { soniox: '0.0621' } }));
  save(entry(IDS.failed, 27 * 60, 7, [{ who: 'ME', text: 'Ask the garage whether the brakes are done.', request: IDS.failed + '-1', handedTo: 0, sent: 'FAILED', why: "service.example can't be reached." }]));
  save(entry(IDS.gap, 50 * 60, 48, [{ who: 'ME', text: 'The first part is written down, and then the train went into a tunnel.' }, { who: 'GAP', from: 14000, to: 39000, why: "no internet, or the service can't be reached" }, { who: 'ME', text: 'After it, everything is there again.' }]));
  save(old({ id: IDS.old, created: now - 74 * 60 * MIN, text: 'Dear Sir or Madam,\n\nplease cancel my subscription at the next possible date.', raw: 'cancel my subscription please at the next date', original: 'cancel my subscription please at the next date', processed: 'x', version: 'processed', textModel: 'anthropic/claude-sonnet-5.5', textCost: '0.000323' }));
  for (const [i, text] of ['What did the garage say about the brakes? Over.', 'Then draft a short reply that we agree. Over.'].entries()) save(old({ id: id(9).replace(/^./, String(i)), created: now - (75 * 60 + 2 - i) * MIN, text, call: 'call-1', knownCost: '0.0006' }));
  ctx.templates.save(null, 'Return request', 'Hello,\n\nI would like to return an item from my order …');
  ctx.profile.addWord('Ljubljana');
  ctx.profile.addWord('Jana');
  ctx.profile.setTopics(['Messages', 'Emails']);
  ctx.prefs.set('onboarded', true);
  ctx.vault.set('openrouterKey', 'sk-or-v1-test');
  ctx.vault.set('sonioxKey', 'test');
  await ctx.vault.flush?.();
}

module.exports = { seed, entry, items, IDS };
