'use strict';
// JevTest.java, and the hands-free judge (Jev.turnBody/turnVerdict).
const test = require('node:test');
const assert = require('node:assert/strict');
const Jev = require('../src/core/jev');

const templates = ['Apartment application', 'Weekly update'];

test('theRequestAsksOnlyWhichTemplate', () => {
  const r = Jev.body('use my weekly update, shipped the panel', templates);
  assert.equal(r.model, Jev.MODEL);
  assert.equal(r.state.dictation, 'use my weekly update, shipped the panel');
  // Only the template, as a choice over "none" and the user's template names: nothing about
  // refining or the assistant (you choose those on the panel).
  assert.deepEqual(Object.keys(r.questions), ['template']);
  const q = r.questions.template;
  assert.equal(q.type, 'choice');
  assert.equal(q.instructions, Jev.TEMPLATE);
  assert.deepEqual(Object.keys(q.criteria), ['none', 'Apartment application', 'Weekly update']);
  assert.equal(q.criteria.none, Jev.TEMPLATE_NONE);
  assert.ok(q.criteria['Weekly update'].includes('"Weekly update"'));
  // No templates (or only one called "none"): no question.
  assert.deepEqual(Jev.body('x', []).questions, {});
  assert.deepEqual(Jev.body('x', ['None']).questions, {});
});

test('theTemplateIsReadAndUnknownsIgnored', () => {
  const r = JSON.parse(
    '{"answers": {"template": {"type": "choice", "choice": "Weekly update", "confidence": 0.9}},' +
      ' "usage": {"cost": 1.9404e-05}}',
  );
  assert.deepEqual(Jev.parse(r, templates), { template: 'Weekly update', cost: 0.000019404 });
  // "none", a name the user doesn't have, a missing answer, nonsense: no template.
  assert.deepEqual(Jev.parse(JSON.parse('{"answers": {"template": {"choice": "Invoice"}}}'), templates), { template: '', cost: null });
  assert.equal(Jev.parse(JSON.parse('{"answers": {"template": {"choice": "none"}}}'), templates).template, '');
  assert.equal(Jev.parse(JSON.parse('{"answers": {"template": "Weekly update"}}'), templates).template, '');
  assert.equal(Jev.parse({}, templates).template, '');
  assert.equal(Jev.parse(null, templates).template, '');
});

// ------------------------------------------------------------------ hands-free (no Java test class)

test('theTurnQuestionNamesTheSendAndEndWords', () => {
  const b = Jev.turnBody('book a table over and out', ['over and out'], ['end the call', ' ']);
  assert.equal(b.model, Jev.MODEL);
  assert.equal(b.state.said, 'book a table over and out');
  const turn = b.questions.turn;
  assert.equal(turn.type, 'choice');
  assert.equal(turn.instructions, Jev.TURN);
  assert.deepEqual(Object.keys(turn.criteria), Jev.TURN_CHOICES);
  assert.ok(turn.criteria.over.startsWith('Ends with a cue that this turn is finished and can go: "over and out" (also mis-heard'), turn.criteria.over);
  assert.ok(turn.criteria.over.includes('Said twice or more ("Over. Over.")'));
  assert.equal(turn.criteria.end, 'Wants to end the whole call: "end the call", "hang up", "bye", "talk later".');
  // Without words, the defaults.
  const none = Jev.turnBody('x', [], []).questions.turn.criteria;
  assert.ok(none.over.includes(': "over" (also mis-heard'));
  assert.ok(none.end.includes(': "end the call", "hang up"'));
});

test('aSendWordAtTheEndComesWithWhatsKnownAboutItAndOnlyThen', () => {
  // Without a candidate Jev gets what it always got: given empty, the fields made it say "over".
  const plain = Jev.turnBody('The shop opens at ten.', ['over'], ['end the call']);
  assert.deepEqual(plain.state, { said: 'The shop opens at ten.' });
  assert.equal(plain.questions.turn.instructions, Jev.TURN);
  const b = Jev.turnBody('The tea is cold by now, over.', ['over'], ['end the call'], { candidate: 'over', pauseBeforeMs: 640.4, quietAfterMs: null });
  assert.deepEqual(b.state, { said: 'The tea is cold by now, over.', send_words: ['over'], send_word_at_end: 'over', pause_before_ms: 640, quiet_after_ms: null });
  assert.equal(b.questions.turn.instructions, Jev.TURN_WITH_WORD);
  // A long turn: its end is enough.
  const long = Jev.turnBody('x'.repeat(3000) + ' over', ['over'], [], { candidate: 'over' });
  assert.equal(long.state.said.length, 1501);
  assert.ok(long.state.said.endsWith(' over'));
});

test('aMishearingGetsItsOwnQuestion', async () => {
  const asked = async (said, words = ['over']) => {
    let body;
    const answers = { turn: { choice: 'question' }, last_word: { choice: 'send_word' } };
    await Jev.turn({ decide: async (b) => ((body = b), { answers }) }, said, words, [], { context: { candidate: 'x' } });
    return body;
  };
  const or = await asked('Did it work? Or');
  assert.deepEqual(or.state, { said: 'Did it work? Or' });
  assert.deepEqual(Object.keys(or.questions), ['last_word']);
  assert.equal(or.questions.last_word.instructions, Jev.LAST_OR);
  assert.deepEqual(or.questions.last_word.criteria, Jev.OR_CRITERIA);
  const hold = await asked('Add milk to the list. Hold on. Hold on.');
  assert.deepEqual(hold.state, { before: 'Add milk to the list.', last_word: 'hold on' });
  assert.equal(hold.questions.last_word.instructions, Jev.LAST_WORD);
  assert.deepEqual(hold.questions.last_word.criteria, Jev.WORD_CRITERIA);
  // A long turn: its end is enough.
  assert.equal((await asked('x'.repeat(3000) + '. Hold on.')).state.before.length, 1501);
  // The send word itself, or another one: the turn question, as always.
  for (const b of [await asked('Did it work? Over.'), await asked('Did it work? Or', ['or']), await asked('Hold on', ['send it'])])
    assert.deepEqual(Object.keys(b.questions), ['turn']);
});

test('aMishearingSendsOnlyWhenJevSaysItWasTheSendWord', async () => {
  const turn = (said, last_word) =>
    Jev.turn({ decide: async () => ({ answers: { last_word }, usage: { cost: 0.00003 } }) }, said, ['over'], [], { context: { candidate: 'x' } });
  const own = await turn('Did it work? Or', { choice: 'own_word', probabilities: { send_word: 0.1, own_word: 0.9 } });
  assert.deepEqual(own, { choice: 'unfinished', send: 0.1, end: 0, cost: 0.00003 });
  const busy = await turn('The door bell. Hold on.', { choice: 'busy', probabilities: { send_word: 0.2, busy: 0.8 } });
  assert.deepEqual([busy.choice, busy.send], ['more', 0.2]);
  const word = await turn('Add milk to the list. Hold on.', { choice: 'send_word', probabilities: { send_word: 0.8 } });
  assert.deepEqual(word, { choice: 'over', send: 0.8, end: 0, cost: 0.00003 });
  // Just under the line, or its choice without numbers.
  assert.ok((await turn('Did it work? Or', { choice: 'send_word', probabilities: { send_word: 0.59 } })).send < Jev.SEND_AT);
  assert.equal((await turn('Did it work? Or', { choice: 'send_word' })).send, 1);
  // No answer: an error the recording shows, never sent.
  await assert.rejects(turn('Did it work? Or', undefined), /Jev gave no answer/);
});

test('theVerdictAddsUpTheDoneChoices', () => {
  const v = Jev.turnVerdict({
    answers: { turn: { choice: 'question', probabilities: { over: 0.2, question: 0.5, request: 0.2, end: 0.05, more: 0.05 } } },
    usage: { cost: 0.00002 },
  });
  assert.equal(v.choice, 'question');
  assert.ok(Math.abs(v.send - 0.9) < 1e-9);
  assert.equal(v.end, 0.05);
  assert.equal(v.cost, 0.00002);
  // Never above 1; only the choice: as sure as it says.
  assert.equal(Jev.turnVerdict({ answers: { turn: { choice: 'over', probabilities: { over: 0.7, request: 0.6 } } } }).send, 1);
  const only = Jev.turnVerdict({ answers: { turn: { choice: 'end', confidence: 0.85 } } });
  assert.deepEqual(only, { choice: 'end', send: 0, end: 0.85, cost: null });
  assert.equal(Jev.turnVerdict({ answers: { turn: { choice: 'request' } } }).send, 1);
  assert.throws(() => Jev.turnVerdict({ answers: {} }), /Jev gave no answer/);
});

test('theJudgeAsksJevAndReportsTheCost', async () => {
  const bodies = [];
  const openRouter = {
    async decide(body, timeoutMs) {
      bodies.push({ body, timeoutMs });
      return { answers: { turn: { choice: 'over', probabilities: { over: 0.9 } } }, usage: { cost: 0.00002 } };
    },
  };
  const costs = [];
  const judge = Jev.makeJudge({ openRouter, sendWords: ['over and out'], endWords: ['end the call'], onCost: (c) => costs.push(c) });
  const v = await judge('that is all over and out');
  assert.deepEqual(v, { choice: 'over', send: 0.9, end: 0, cost: 0.00002 });
  assert.deepEqual(costs, [0.00002]);
  assert.equal(bodies[0].timeoutMs, Jev.TIMEOUT_MS);
  assert.equal(bodies[0].body.state.said, 'that is all over and out');
});
