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

// ------------------------------------------------------------------ the send word

test('theSendWordQuestionGetsWhatComesBeforeIt', () => {
  const b = Jev.sendWordBody('Wait until the show is', 'over');
  assert.equal(b.model, Jev.MODEL);
  assert.deepEqual(b.state, { before: 'Wait until the show is' });
  const q = b.questions.send_word;
  assert.ok(q.instructions.includes('end every message with the word "over"'));
  assert.deepEqual(Object.keys(q.criteria), ['send_word', 'own_word']);
  assert.ok(!JSON.stringify(Jev.sendWordBody('x', 'send it')).includes('%s'));
  // A long turn: its end is enough.
  assert.equal(Jev.sendWordBody('x'.repeat(3000), 'over').state.before.length, 1501);
});

test('theSendWordVerdictIsItsProbability', async () => {
  const answer = { answers: { send_word: { choice: 'send_word', probabilities: { send_word: 0.8, own_word: 0.2 } } }, usage: { cost: 0.00003 } };
  let timeout;
  const v = await Jev.meant({ decide: async (_b, ms) => ((timeout = ms), answer) }, 'Add milk.', 'over');
  assert.deepEqual(v, { send: 0.8, cost: 0.00003 });
  assert.equal(timeout, Jev.TIMEOUT_MS);
  // No answer: an error the recording shows, never sent.
  await assert.rejects(Jev.meant({ decide: async () => ({ answers: {} }) }, 'Add milk.', 'over'));
});
