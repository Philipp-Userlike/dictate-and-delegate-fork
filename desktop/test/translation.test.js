'use strict';
// A translation read live: what the chat's rows say about it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Chat, Item } = require('../src/core/chat');
const { Places } = require('../src/core/places');
const words = require('../src/core/words');

const item = (over) => Object.assign(new Item(), { who: 'ME', text: 'Guten Morgen', at: 1 }, over);

function rows(view, ...items) {
  const chat = new Chat();
  for (const i of items) chat.add(item(i));
  const places = new Places({ hub: { name: () => 'Me', robot: () => ({}) } });
  return places.rows({ chat, view: view && { live: null, into: '', theirs: '', ...view } });
}

test('wordsGoOnWhenAllThatWasThereIsStillThere', () => {
  assert.ok(words.goesOn('We need fo', 'We need four tables'));
  assert.ok(words.goesOn('We need', 'We need'));
  assert.ok(!words.goesOn('We need four', 'We need'));
  assert.ok(!words.goesOn('We need four', 'We want four tables'));
  assert.ok(!words.goesOn('', 'We'));
});

test('untilAnotherLanguageIsHeardItSaysWhatItWaitsFor', () => {
  assert.equal(rows({ into: 'de' }, {}).at(-1).trNote, 'Translated once another language is heard');
  assert.equal(rows({ into: 'de', theirs: 'en' }, {}).at(-1).trNote, '');
  assert.equal(rows({ into: '' }, {}).at(-1).trNote, '');
});

test('originalAndTranslationTakeTurnsWhileItIsTranslatedAndAfter', () => {
  assert.equal(rows({ into: 'de' }, {}).at(-1).pair, true);
  assert.equal(!!rows({ into: '' }, {}).at(-1).pair, false);
  assert.equal(rows(null, { who: 'OTHER', number: 1, text: 'Good morning', tr: 'Guten Morgen' }).at(-1).pair, true);
});
