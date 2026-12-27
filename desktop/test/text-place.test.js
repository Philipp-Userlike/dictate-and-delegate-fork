'use strict';
// Port of TextPlaceTest.java: the text's own place, what Insert and Copy take, and what stays in the chat.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Chat, Item, NOBODY, BUILT_IN, YOU, english } = require('../src/core/chat');
const { along } = require('../src/core/places');
const BuiltIn = require('../src/core/built-in');

const said = (c, who, number, text, handedTo, request) => c.add(new Item({ who, number, text, handedTo, request }));
const me = (c, text) => said(c, 'ME', 0, text, NOBODY, '');
const made = (c, from, request, insert, title, text) => Object.assign(said(c, 'ASSISTANT', from, text, NOBODY, request), { insert, title });
const part = (answer, n) => BuiltIn.parts(answer, 'Here.')[n];

test('whatYouSaidIsOneRunningText', () => {
  const c = new Chat();
  me(c, "I'll be late. ");
  me(c, 'Order a coffee.');
  assert.equal(c.mine(english), "I'll be late. Order a coffee.");
  assert.equal(c.sheet(english).items.length, 1);
  assert.ok(!c.talk());
  const gap = new Item();
  gap.who = 'GAP';
  gap.from = 5;
  gap.to = 900;
  c.add(gap);
  me(c, 'Thanks.');
  assert.equal(c.sheet(english).items.length, 3, "What isn't written down yet keeps its place");
  assert.equal(c.mine(english), "I'll be late. Order a coffee. Thanks.");
});

test('aStrayWordOfSomebodyElseDoesNotLabelIt', () => {
  const c = new Chat();
  me(c, 'I will be ten minutes late today so please order a coffee for me and one of those things.');
  said(c, 'OTHER', 2, 'Yes.', NOBODY, '');
  assert.ok(!(c.mine(english).includes('Person 2')));
  said(c, 'OTHER', 2, 'All right, I will do that, see you in a moment then.', NOBODY, '');
  assert.ok(c.mine(english).includes('Person 2: '));
  assert.ok(c.talk());
});

test('anotherTextNeverReplacesWhatWasSaid', () => {
  const c = new Chat();
  said(c, 'ME', 0, 'The tap drips, make it an email.', BUILT_IN, 'a');
  made(c, BUILT_IN, 'a', false, '', "It's an email now.");
  const mail = made(c, BUILT_IN, 'a', true, 'Email', 'Dear Mr. Weber, the tap drips.');
  assert.deepEqual(c.texts(), [mail]);
  assert.equal(c.mine(english), 'The tap drips, make it an email.');
  const mine = c.text(YOU, '', 'Dear Anna, the tap drips.', mail.id, 9);
  assert.equal(c.texts().length, 2);
  assert.equal(mail.text, 'Dear Mr. Weber, the tap drips.');
  assert.equal(c.text(YOU, '', 'Dear Anna, it drips.', mine.id, 10), mine, 'A change goes on in your own version');
  assert.equal(c.texts().length, 2);
  c.text(YOU, '', 'Another', 0, 11);
  assert.equal(c.texts().length, 3, "From another version it's another one");
  const again = Chat.from(c.json());
  assert.equal(again.texts()[0].title, 'Email');
  assert.equal(again.texts()[1].text, 'Dear Anna, it drips.');
});

test('aChangeByHandAloneIsNoChat', () => {
  const c = new Chat();
  me(c, 'Hello there');
  c.text(YOU, '', 'Hello there!', 0, 1);
  assert.ok(!c.talk());
  assert.ok(c.anyWords());
});

test('theSentenceThatCameWithAText', () => {
  const c = new Chat();
  said(c, 'ME', 0, 'One', BUILT_IN, 'a');
  const talk = made(c, BUILT_IN, 'a', false, '', 'Done.'), text = made(c, BUILT_IN, 'a', true, 'One', 'One.');
  said(c, 'ME', 0, 'Shorter', BUILT_IN, 'b');
  const alone = made(c, BUILT_IN, 'b', true, 'Two', '1.');
  assert.equal(along(c, text), talk);
  assert.equal(along(c, alone), null);
  assert.equal(along(c, null), null);
});

// Whatever was said is on the sheet, or in a message with a copy button.
test('aMessageToAnAssistantIsNoText', () => {
  let c = new Chat();
  me(c, "I'll be late.");
  assert.ok(c.own());
  assert.equal(c.message(c.items[0], english), '', "Said to nobody: it's on the sheet");
  c = new Chat();
  const one = said(c, 'ME', 0, 'How long do I boil', 0, 'a'), two = said(c, 'ME', 0, 'eggs?', 0, 'a');
  const first = made(c, 0, 'a', false, '', 'Six minutes.'), second = made(c, 0, 'a', false, '', 'Seven for large ones.');
  assert.ok(!c.own());
  assert.ok(!c.notMade());
  assert.equal(c.message(one, english), '', 'One button for the message, at its end');
  assert.equal(c.message(two, english), 'How long do I boil eggs?');
  assert.equal(c.message(first, english), '');
  assert.equal(c.message(second, english), 'Six minutes.\n\nSeven for large ones.');
  const news = made(c, 0, '', false, '', 'By the way.');
  assert.equal(c.message(news, english), 'By the way.');
  // Let go, and dictated since: that is the text, not what the assistant was asked.
  me(c, 'Dear Anna,');
  me(c, 'see you at ten.');
  assert.ok(c.own());
  assert.equal(c.mine(english), 'Dear Anna, see you at ten.');
  assert.equal(c.sheet(english).items[0].text, 'Dear Anna, see you at ten.');
  assert.equal(c.message(two, english), 'How long do I boil eggs?');
});

test('severalPeoplesMessageSaysWhoSaidWhat', () => {
  const c = new Chat();
  said(c, 'ME', 0, 'Shall we meet at ten?', 0, 'a');
  const last = said(c, 'OTHER', 2, 'Ten is fine for me, at the station.', 0, 'a');
  assert.equal(c.message(last, english), 'Me: Shall we meet at ten?\n\nPerson 2: Ten is fine for me, at the station.');
  assert.equal(c.message(c.items[0], english), '');
});

test('theLineThatHandsOverTheSoundIsNoText', () => {
  const c = new Chat();
  said(c, 'ME', 0, 'Shall we meet at ten?', 0, 'a');
  said(c, 'OTHER', 2, 'Ten is fine for me, at the station.', 0, 'a');
  made(c, 0, 'a', true, '', 'See you at ten.');
  said(c, 'ME', 0, 'The sound of this recording (0:20)', 0, 'b').sound = true;
  assert.equal(c.mine(english), 'Me: Shall we meet at ten?\n\nPerson 2: Ten is fine for me, at the station.');
});

test('aTextTheBuiltInOneCouldNotMakeIsStillYours', () => {
  const c = new Chat();
  const i = said(c, 'ME', 0, 'It drips.', BUILT_IN, 'a');
  i.sent = 'THERE';
  assert.ok(!c.notMade());
  i.sent = 'FAILED';
  assert.ok(c.notMade());
  assert.equal(c.mine(english), 'It drips.');
  i.handedTo = 0;
  assert.ok(!c.notMade(), 'A message to a connected one has its button and can be sent again');
});

test('whatWasDictatedStaysTheTextWhenItIsGivenAway', () => {
  let c = new Chat();
  said(c, 'ME', 0, 'How long do I boil eggs?', 0, 'a');
  made(c, 0, 'a', false, '', 'Six minutes.');
  const i = me(c, 'Dear Anna, see you at ten.');
  assert.ok(c.ownLast());
  i.dictated = 'b';
  i.handedTo = BUILT_IN;
  i.request = 'b';
  i.sent = 'THERE';
  c = Chat.from(c.json());
  assert.ok(c.given());
  assert.ok(!c.ownLast());
  assert.equal(c.mine(english), 'Dear Anna, see you at ten.', 'Not the question from before');
  c.items[2].handedTo = 0;
  assert.ok(!c.given(), 'A message to a connected one');
});

test('theTextIsWhatWasGivenLastWithItsMissingStretch', () => {
  const c = new Chat();
  said(c, 'ME', 0, 'First email.', BUILT_IN, 'a').dictated = 'a';
  made(c, BUILT_IN, 'a', true, 'First', 'The first email.');
  said(c, 'ME', 0, 'Start.', BUILT_IN, 'b').dictated = 'b';
  const gap = said(c, 'GAP', 0, '', NOBODY, '');
  gap.dictated = 'b';
  said(c, 'ME', 0, 'End.', BUILT_IN, 'b').dictated = 'b';
  assert.equal(c.mine(english), 'Start. End.');
  assert.equal(c.sheet(english).items.length, 3, 'The hole is shown');
  gap.who = 'ME';
  gap.text = 'Middle.';
  assert.ok(!c.own(), "Written down later it isn't a text of its own");
  assert.equal(c.mine(english), 'Start. Middle. End.');
});

test('aStretchKeepsItsTextWhoeverGetsItFirst', () => {
  const c = new Chat();
  const words = said(c, 'ME', 0, 'Start.', 0, 'a'), gap = said(c, 'GAP', 0, '', NOBODY, '');
  words.dictated = gap.dictated = 'a';
  assert.ok(!c.own(), 'All of it went to a connected one');
  gap.who = 'ME';
  gap.text = 'Middle.';
  assert.ok(c.own(), 'Nobody has that yet');
  assert.equal(c.mine(english), 'Middle.');
  gap.who = 'GAP';
  gap.text = '';
  words.handedTo = BUILT_IN; // Then the built-in assistant.
  words.request = 'b';
  assert.equal(c.mine(english), 'Start.');
  assert.equal(c.sheet(english).items.length, 2, 'The hole is shown');
  gap.who = 'ME';
  gap.text = 'Middle.';
  assert.equal(c.mine(english), 'Start. Middle.');
});

test('aFailedMessageIsTheTextWithoutWhatOthersWereAsked', () => {
  const c = new Chat();
  said(c, 'ME', 0, 'How long do I boil eggs?', 0, 'a');
  made(c, 0, 'a', false, '', 'Six minutes.');
  said(c, 'ME', 0, 'Dear Anna.', BUILT_IN, 'b').sent = 'FAILED';
  assert.equal(c.mine(english), 'Dear Anna.');
  c.items[0].dictated = 'a'; // A text from before, which only got talk back.
  assert.equal(c.mine(english), 'Dear Anna.');
});

test('aStrayWordDoesNotLabelAMessage', () => {
  const c = new Chat();
  said(c, 'ME', 0, 'Please order a coffee for me and one of those almond things.', 0, 'a');
  said(c, 'OTHER', 2, 'Yes.', 0, 'a');
  const end = said(c, 'ME', 0, 'And hurry.', 0, 'a');
  assert.equal(c.message(end, english), 'Please order a coffee for me and one of those almond things. Yes. And hurry.');
});

test('aStretchForAnAssistantIsInTheChat', () => {
  const c = new Chat();
  const gap = new Item();
  gap.who = 'GAP';
  gap.handedTo = 0;
  gap.request = 'a';
  c.add(gap);
  assert.ok(c.talk());
  assert.equal(c.message(gap, english), '');
});

test('itIsCalledWhatItIs', () => {
  const c = new Chat();
  assert.equal(c.kind(), 'DICTATION');
  me(c, "I'll be late today.");
  c.text(YOU, '', "I'll be late.", 0, 1);
  assert.equal(c.kind(), 'DICTATION');
  said(c, 'OTHER', 2, 'All right, I will do that, see you then.', NOBODY, '');
  assert.equal(c.kind(), 'CONVERSATION');
  said(c, 'ME', 0, 'Sum it up.', 0, 'a');
  assert.equal(c.kind(), 'CHAT');
});

test('anAnswerIsTakenApart', () => {
  const a = 'I cleaned it up.\n<insert title="Email to Mr. Weber">\nDear Mr. Weber,\n\nit drips.\n</insert>';
  assert.equal(BuiltIn.parts(a, 'Here.').length, 2);
  assert.deepEqual(part(a, 0), { insert: false, title: '', text: 'I cleaned it up.' });
  assert.deepEqual(part(a, 1), { insert: true, title: 'Email to Mr. Weber', text: 'Dear Mr. Weber,\n\nit drips.' });
  assert.deepEqual(part('<insert>It drips.</insert>', 0), { insert: false, title: '', text: 'Here.' }, 'Only a text');
  assert.deepEqual(BuiltIn.parts('Six minutes.', 'Here.'), [{ insert: false, title: '', text: 'Six minutes.' }]);
  assert.equal(part('Done. <insert title="A">It dri', 1).text, 'It dri', 'Cut off, nothing is lost');
  assert.equal(BuiltIn.parts('Both. <insert title="A">a</insert> <insert title="B">b</insert>', 'Here.').length, 3, 'Two texts');
  assert.equal(part("X <INSERT title='A \"B\"'>b</INSERT>", 1).text, 'b', 'A quote in the title');
  assert.equal(BuiltIn.parts('<insert title="A"></insert>', 'Here.').length, 0);
});

test('aTemplateThatWasNotCheckedIsSaidFirst', () => {
  const p = BuiltIn.without(BuiltIn.parts('Shorter now. <insert title="Mail">Hello</insert>', 'Here.'), 'No template.');
  assert.equal(p.length, 2);
  assert.equal(p[0].text, 'No template.\n\nShorter now.');
  assert.equal(p[1].text, 'Hello');
  assert.equal(BuiltIn.without([{ insert: true, title: '', text: 'Hello' }], 'No template.')[0].text, 'No template.');
});

test('theModelSeesItsTextsAndYourChange', () => {
  const c = new Chat();
  said(c, 'ME', 0, 'The tap drips.', BUILT_IN, 'a');
  made(c, BUILT_IN, 'a', false, '', 'Done.');
  const t = made(c, BUILT_IN, 'a', true, 'Email', 'It drips.');
  c.text(YOU, '', 'It drips a lot.', t.id, 1);
  said(c, 'ME', 0, 'Shorter.', BUILT_IN, 'b');
  const m = BuiltIn.messages(c, 'b', () => '', []);
  assert.equal(m.length, 3);
  assert.equal(m[1].content, 'Done.\n<insert title="Email">It drips.</insert>');
  assert.ok(m[2].content.includes('It drips a lot.'), m[2].content);
  assert.ok(m[2].content.endsWith('Shorter.'));
});
