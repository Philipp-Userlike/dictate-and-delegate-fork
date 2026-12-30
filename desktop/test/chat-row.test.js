'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { row, how, translating } = require('../src/core/chat-row');
const { Chat, Item, BUILT_IN } = require('../src/core/chat');

/** The assistants' buttons: [text, title]. */
function robots(view, over) {
  const chat = new Chat();
  chat.add(Object.assign(new Item(), { who: 'ME', text: 'Hello there', at: 1 }));
  const s = { chat, view: view ? { phase: 'RECORDING', assistant: -2, into: '' } : null, recordedMs: 1000 };
  const looks = { offered: () => [BUILT_IN, 0], robot: () => ({ image: 0, color: '#fff' }), name: (a) => (a === BUILT_IN ? 'Built-in assistant' : 'Ada') };
  return row(s, { over, text: true, keys: {} }, looks).filter((b) => b.k === 'robot').map((b) => [b.text, b.title]);
}

test('theBuiltInAssistantIsCalledByItsNameLikeTheOthers', () => {
  const titles = ['Hand it to Built-in assistant', 'Hand it to Ada'];
  const as = (a, b) => [[a, titles[0]], [b, titles[1]]];
  assert.deepEqual(robots(false, false), as('Built-in assistant', 'Ada'));
  assert.deepEqual(robots(false, true), as('Built-in', 'Ada'));
  assert.deepEqual(robots(true, false), as('Built-in assistant', 'Ada'));
  assert.deepEqual(robots(true, true), as('', ''));
});

test('theComputersSoundCanBeSwitchedWithAnAssistantChosenToo', () => {
  const looks = { offered: () => [0], robot: () => ({ image: 0, color: '#fff' }), name: () => 'Ada' };
  const sources = (assistant, computerSound) => {
    const s = { chat: new Chat(), view: { phase: 'RECORDING', assistant, into: '', every: 60 }, recordedMs: 1000, computerSound };
    return row(s, { over: true, keys: {} }, looks).filter((b) => b.k === 'sources').map((b) => [b.act, b.arg, b.on]);
  };
  for (const assistant of [-2, 0]) {
    assert.deepEqual(sources(assistant, false), [['computerSound', true, false]]);
    assert.deepEqual(sources(assistant, true), [['computerSound', false, true]]);
  }
});

test('translationCanBeSwitchedWithAnAssistantChosenToo', () => {
  const looks = { offered: () => [0], robot: () => ({ image: 0, color: '#fff' }), name: () => 'Ada' };
  for (const assistant of [-2, 0])
    for (const into of ['', 'de']) {
      const s = { chat: new Chat(), view: { phase: 'RECORDING', assistant, into, every: 60 }, recordedMs: 1000 };
      assert.deepEqual(row(s, { over: true, keys: {} }, looks).filter((b) => b.act === 'translate').map((b) => [b.arg, b.on]), [[!into, !!into]]);
    }
});

test('itSaysWhatTranslatesAndBetweenWhichLanguages', () => {
  const s = (over) => ({ view: { phase: 'RECORDING', into: 'en', theirs: '', ...over } });
  assert.equal(translating(s({ into: '' }), 'Soniox', ''), '');
  assert.equal(translating(s({ phase: 'WRITING' }), 'Soniox', ''), '');
  assert.equal(translating(s(), 'Soniox', ''), 'Waiting for a language other than English · Soniox translates');
  assert.equal(translating(s(), 'ElevenLabs Scribe', 'Qwen'), 'Waiting for a language other than English · Qwen translates');
  assert.equal(translating(s({ theirs: 'de' }), 'Soniox', ''), 'English ⇄ Deutsch · Soniox translates');
  assert.equal(translating(s({ theirs: 'de' }), 'ElevenLabs Scribe', 'Qwen'), 'English ⇄ Deutsch · ElevenLabs Scribe writes, Qwen translates');
});

test('withAnAssistantItStillSaysWhatTranslates', () => {
  const s = { chat: new Chat(), view: { phase: 'RECORDING', assistant: 0, into: 'en', live: {} } }, looks = { name: () => 'Ada' };
  assert.equal(how(s, looks, ['over'], '', 'Soniox'), 'Soniox translates · Say “over” or click Send');
  assert.equal(how(s, looks, [], '⌃⇧⏎', 'Qwen'), 'Qwen translates · Press ⌃⇧⏎ to send');
  s.view.into = '';
  assert.equal(how(s, looks, ['over'], '', 'Soniox'), 'Say “over” or click Send: it goes to Ada');
});
