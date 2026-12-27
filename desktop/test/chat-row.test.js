'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { row } = require('../src/core/chat-row');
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
