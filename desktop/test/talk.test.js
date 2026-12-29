'use strict';
// Port of SendWordTest.java, TalkTextTest.java, MarkdownTest.java and AssistantsTest.java: what is said to send,
// what the text models are asked, how an answer is drawn, and whose setting is whose.
const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('../src/core/send-word');
const { TalkText, FAST, CAREFUL } = require('../src/core/talk-text');
const Markdown = require('../src/core/markdown');
const assistants = require('../src/core/assistants');
const outbox = require('../src/core/outbox');

const send = W.list(W.DEFAULT_SEND);

test('wordListsComeFromTheSetting', () => {
  assert.deepEqual(send, ['over']);
  assert.deepEqual(W.list(' a ,, b c\n ,'), ['a', 'b c']);
  assert.deepEqual(W.list(''), []);
});

test('aSendWordCountsOnlyAtTheEnd', () => {
  assert.equal(W.endsWith('Book a table for Friday. Over.', send), 'Book a table for Friday.');
  assert.equal(W.endsWith('book a table, over!', send), 'book a table');
  assert.equal(W.endsWith('Buch einen Tisch. Schick ab.', W.list('over, schick ab')), 'Buch einen Tisch.');
  assert.equal(W.endsWith('Over.', send), '');
  assert.equal(W.endings('…of the two buses. Over. Over.', send), 2);
  assert.equal(W.endings('…of the two buses. Over. Over. Over.', send), 3);
  assert.equal(W.endings('Over over, over', send), 3);
  assert.equal(W.endings('…to Jana over. So, over.', send), 1);
  assert.equal(W.endings('Over.', send), 1);
  assert.equal(W.endings('Over the weekend I want to rest.', send), 0);
  // Not at the end, or only part of a word: keep listening.
  assert.equal(W.endsWith('Over the weekend I want to rest.', send), null);
  assert.equal(W.endsWith('We went to Hanover', send), null);
  assert.equal(W.endsWith("I'll hand it over to her soon", send), null);
  // "over" ending a sentence matches too: whether it was the send word is Jev's to say.
  assert.equal(W.endsWith('The hall stays closed for 3 days until the fair is over.', send), 'The hall stays closed for 3 days until the fair is');
  // Apostrophes, accents and case don't matter.
  assert.equal(W.endsWith("Danke, das war's!", W.list('das wars')), 'Danke');
  assert.equal(W.endsWith('', send), null);
});

test('overMisheardIsACandidateAndOnlySendWordsAreNoMessage', () => {
  assert.deepEqual(W.sendCandidates(['Over']), ['Over', 'or', 'hold on', 'ova', 'ober', 'offer', 'oliver']);
  assert.deepEqual(W.sendCandidates(['send it']), ['send it']);
  assert.ok(W.onlySendWords('Over, or, over.', ['over']));
  assert.ok(W.onlySendWords('', ['over']));
  assert.ok(!W.onlySendWords('Book it. Over.', ['over']));
  // Mishearings alone are words of yours ("offer or"), not send words.
  assert.ok(!W.onlySendWords('Offer or.', ['over']));
  // Of several words as well.
  assert.ok(W.onlySendWords('Over. Hold on.', ['over']));
  assert.ok(!W.onlySendWords('Hold on.', ['over']));
  assert.ok(!W.onlySendWords('Oliver. Over.', ['over']), 'the first may be yours');
  assert.ok(W.onlySendWords('Over and out. Over and out.', ['over and out']));
});

test('aMisheardSendWordIsFoundWithWhatComesBefore', () => {
  assert.deepEqual(W.misheard('Did it work? Or.', ['over']), { word: 'or', before: 'Did it work?', apart: true });
  assert.deepEqual(W.misheard('Add milk. Hold on. Hold on.', ['over']), { word: 'hold on', before: 'Add milk.', apart: true });
  assert.deepEqual(W.misheard('Did it arrive, Oliver?', ['over']), { word: 'oliver', before: 'Did it arrive', apart: true });
  assert.deepEqual(W.misheard('Hold on.', ['over']), { word: 'hold on', before: '', apart: false });
  // Yours stays: only sentences of their own go twice.
  assert.deepEqual(W.misheard('Write to Oliver. Oliver.', ['over']), { word: 'oliver', before: 'Write to Oliver.', apart: true });
  assert.deepEqual(W.misheard('Oliver. Oliver.', ['over']), { word: 'oliver', before: 'Oliver.', apart: true });
  assert.equal(W.misheard('Can you call Oliver?', ['over']).apart, false);
  // Only as whole words, and only the same one: "tea or" stays in front of it.
  assert.equal(W.misheard('We hold onto', ['over']), null);
  assert.equal(W.misheard('Coffee or tea or. Hold on.', ['over']).before, 'Coffee or tea or.');
  // The send word itself, or a mishearing of another one: not one.
  assert.equal(W.misheard('It is over.', ['over']), null);
  assert.equal(W.misheard('Hold on.', ['send it']), null);
});

test('overIsFoundByItsSoundInOtherAlphabetsAndSpellings', () => {
  for (const w of ['Ова', 'Овер.', 'обер', 'Οβερ', 'Όβερ', 'אובר', 'أوفر', 'اوور', 'ओवर', 'ওভার', 'ஓவர்', 'ఓవర్', 'ઓવર', 'ਓਵਰ', 'ಓವರ್', 'ഓവർ', 'โอเวอร์', 'オーバー', 'オーヴァー', 'おーばー', '오버', 'ოვერ', 'օվեր', 'Ovar', 'Ouver', 'Oba']) {
    const end = W.misheard('That is all. ' + w, ['over']);
    assert.ok(end, w);
    assert.equal(end.before, 'That is all.', w);
    assert.ok(end.apart, w);
  }
  // Hums, a yes and other words in the same letters stay in the message.
  for (const w of ['ممم', 'हम', 'म', 'はい', '네', '예', '오케이', 'Да', 'ок', 'ага', 'うん', 'そう', 'ne', 'Off', 'aber', 'how', 'Eva', 'about']) assert.equal(W.misheard('That is all. ' + w, ['over']), null, w);
  assert.equal(W.misheard('That is all. Ова.', ['send it']), null);
  assert.deepEqual(W.misheard('What else was open? Ова. Ова.', ['over']), { word: 'ова', before: 'What else was open?', apart: true });
  assert.ok(W.onlySendWords('Over. Ова.', ['over']));
  assert.ok(!W.onlySendWords('Ова.', ['over']));
});

test('whatTheLiveTextWroteForTheSendWordIsFoundByTheWordsBeforeIt', () => {
  const extra = (text, heard) => W.extraWords(text, heard, ['over']);
  assert.equal(extra('Add milk or.', 'Add milk. Over.'), 1);
  assert.equal(extra('We do it one by 1 or', 'We do it one by one. Over.'), 1);
  assert.equal(extra('We meet face to phase, or', 'We meet face to face. Over.'), 1);
  assert.equal(extra('We should do that um right or', 'We should do that. Over.'), 0);
  assert.equal(extra('Add milk. Olba.', 'Add milk. Over.'), 0);
  assert.equal(extra('Add milk. Or.', 'Add milk. Over. Over.'), 1);
  assert.equal(extra('Raise it by 10 percent', 'Raise it by 10%. Over.'), 0);
  assert.equal(extra('Let us meet at 5 pm', 'Let us meet at 5pm. Over.'), 0);
  assert.equal(extra('Add milk. Hold on.', 'Add milk. Over.'), 2);
  assert.equal(extra('Add milk.', 'Add milk. Over.'), 0, 'nothing was written for it');
  assert.equal(extra('Add milk. Hold on. Hold on.', 'Over.'), 4, 'nothing before it to look for: the known ones');
  assert.equal(extra('Call Oliver', 'Call Oliver, over.'), 0);
  assert.equal(extra('Is it broken or', 'over'), 0, 'nothing sets it apart, so it may be yours');
  assert.equal(extra('The milk and the bread and the cheese', 'milk over'), 0, 'too much follows');
  assert.equal(W.cut('Add milk. Hold on.', 2), 'Add milk.');
  assert.equal(W.cut(' Add milk. ', 0), 'Add milk.');
});

// ------------------------------------------------------------------ the text models

/** Answers in turn; null fails. */
function models(...answers) {
  const f = {
    asked: [],
    noUse: false,
    pointless: () => f.noUse,
    async chat(body) {
      f.asked.push(body);
      const content = answers.shift();
      if (content === null) throw new Error('busy');
      return { choices: [{ message: { content } }] };
    },
  };
  return f;
}

test('aLine', async () => {
  const f = models('<line>Buenos días.</line>');
  assert.equal(await new TalkText(f).translate('Guten Tag.', 'de', 'es', ['Hallo.']), 'Buenos días.');
  const [b] = f.asked;
  assert.equal(b.model, FAST);
  assert.equal(b.provider.allow_fallbacks, false, "only the fast host, or it isn't fast");
  assert.ok(b.messages[1].content.includes('<context>\nHallo.\n</context>\n<line>Guten Tag.</line>'));
  assert.ok(b.max_tokens <= 8192, 'the cloud takes no more');
});

test('theSecondModelStepsIn', async () => {
  const f = models(null, '', 'Buenos días.');
  assert.equal(await new TalkText(f).translate('Guten Tag.', 'de', 'es', []), 'Buenos días.');
  assert.equal(f.asked[2].model, CAREFUL);
  assert.ok(!('provider' in f.asked[2]));
});

test('withoutCreditItIsNotTriedAgain', async () => {
  const f = models(null, null, null);
  f.noUse = true;
  await assert.rejects(new TalkText(f).translate('Guten Tag.', 'de', 'es', []), /busy/);
  assert.equal(f.asked.length, 1);
});

// ------------------------------------------------------------------ an answer's signs

const runs = (text) => Markdown.runs(text).map((r) => `[${r.bold ? 'b' : ''}${r.italic ? 'i' : ''}${r.code ? 'c' : ''}${r.gone ? 's' : ''}${r.link ? `<${r.link}>` : ''}:${r.text}]`).join('');

test('stylesInALine', () => {
  assert.equal(runs('The **Thursday** and *maybe* `a_b * c`.'), '[:The ][b:Thursday][: and ][i:maybe][: ][c:a_b * c][:.]');
  assert.equal(runs('**all *of* it**'), '[b:all ][bi:of][b: it]');
  assert.equal(runs('see [the page](https://example.org/a_b) or https://example.org/x.'), '[:see ][<https://example.org/a_b>:the page][: or ][<https://example.org/x>:https://example.org/x][:.]');
  assert.equal(runs('~~gone~~'), '[s:gone]');
});

test('whatIsNoSignStays', () => {
  for (const s of ['2 * 3 * 4 = 24', 'snake_case_name', 'a ** b', '**open', '5 < 6 and #1', 'costs 3* or 4*']) assert.equal(runs(s), `[:${s}]`);
  assert.equal(runs('\\*not\\*'), '[:*not*]');
  assert.equal(runs('[run](javascript:x)'), '[:run]', 'only pages open');
});

test('linesAndLists', () => {
  const l = Markdown.lines('## Plan\n- one\n  - two\n3. three\n> said\n---\n| a | b |\n|---|---|\n| 1 | 2 |\n```\n# code\n```\nend');
  assert.deepEqual(
    l.map((x) => x.kind + x.mark + ' ' + x.text),
    ['HEADING Plan', 'ITEM• one', 'ITEM• two', 'ITEM3. three', 'QUOTE said', 'RULE ', 'ROW a  ·  b', 'ROW 1  ·  2', 'CODE # code', 'TEXT end'],
  );
  assert.equal(l[2].depth, 1);
});

test('readAloudWithoutSigns', () => {
  assert.equal(Markdown.plain('## Plan\n- **one** and `two`\n3. see [the page](https://example.org)'), 'Plan\none and two\n3. see the page');
});

test('thePiecesOfAnAnswerFindTheirLines', () => {
  assert.equal(Markdown.join('One.', 'Two.'), 'One. Two.');
  assert.equal(Markdown.join('One:', '- a'), 'One:\n- a');
  assert.equal(Markdown.join('- a', '- b'), '- a\n- b');
  assert.equal(Markdown.join('**Title**', 'Text'), '**Title**\nText');
  assert.equal(Markdown.join('One.\n\n', 'Two.'), 'One.\n\nTwo.');
});

// ------------------------------------------------------------------ two assistants

test('theFirstKeepsItsSettingsAndTheSecondHasItsOwn', () => {
  assert.equal(assistants.key(0, 'linkAddress'), 'linkAddress');
  assert.equal(assistants.key(1, 'linkAddress'), 'a2.linkAddress');
  assert.equal(assistants.clamp(-3), 0);
  assert.equal(assistants.clamp(7), 1);
  assert.equal(assistants.of({}), 0);
  assert.equal(assistants.of({ assistant: 1 }), 1);
});

test('aReportHoldsNoLineWithTheOtherAssistantsAddress', () => {
  const log =
    '2026-11-06T09:00:00.000+01:00 | link said | req abc123 | GET one.example/v1/ws | 101 | 900 ms\n' +
    '2026-11-06T09:00:01.000+01:00 | link file | req wrk001 | PUT two.example/v1/files/f1 | 502 | 300 ms\n' +
    '2026-11-06T09:00:03.000+01:00 | transcribe | POST openrouter.ai/api/v1/audio/transcriptions | 200 | 2100 ms\n';
  const first = outbox.ownLines(log, ['two.example']);
  assert.ok(first.includes('req abc123') && first.includes('transcribe') && !first.includes('two.example'));
  const second = outbox.ownLines(log, ['one.example']);
  assert.ok(second.includes('req wrk001') && second.includes('transcribe') && !second.includes('req abc123'));
});

test('failuresGoToTheirAssistantAndTheRestToTheFirstThatTakesMessages', () => {
  const list = [];
  outbox.addFailure(list, 'chief:abc123', 'chief', 'Message, request abc123', 'HTTP 502', 0, 1000);
  outbox.addFailure(list, 'chief:wrk001', 'chief', 'Message, request wrk001', 'HTTP 502', 1, 1000);
  outbox.addFailure(list, 'recording:n1', 'recording', 'Recording', 'timeout', outbox.NONE, 1000);
  // Both take messages: each its own; the recording to the first.
  assert.equal(outbox.forAssistant(list, 0, 0).length, 2);
  assert.deepEqual(outbox.forAssistant(list, 1, 0).map((f) => f.key), ['chief:wrk001']);
  // Only the second takes messages: the recording goes there.
  assert.equal(outbox.forAssistant(list, 0, 1).length, 1);
  assert.equal(outbox.forAssistant(list, 1, 1).length, 2);
});
