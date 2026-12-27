'use strict';
// Talking with an assistant: the second shortcut starts it, answers are read aloud, the first one sends,
// the second ends it. Then sending by voice, and quitting in the middle. Run: scripts/e2e.sh talk

const assert = require('assert/strict');
const { fakeSoniox, fakeOpenRouter } = require('../support/fake-speech');
const { fakeLink } = require('../support/fake-link');
const { sleep, waitFor } = require('../../src/core/util');

module.exports = async function talk(dd) {
  const { ctx, hub, recorder, small } = dd;
  const soniox = await fakeSoniox(), router = await fakeOpenRouter(), service = await fakeLink({ name: 'Alfred' });
  Object.assign(process.env, { DD_SONIOX_URL: soniox.url, DD_OPENROUTER_URL: router.url });
  ctx.vault.set('openrouterKey', 'sk-or-v1-test');
  ctx.vault.set('sonioxKey', 'test');
  await require('../../src/core/link').connect(ctx, 0, service.link);
  service.answer = (f, x) => (x.say('The museum closes at six.', { to: f.id, call: f.call }), x.done(f.id));

  await recorder.talk();
  assert.ok(hub.now, 'it records');
  await waitFor(() => soniox.bytes > 3200, 8000, 'sound at the live service');
  const id = hub.now.id;
  assert.equal(hub.now.session.view().aloud, true);
  assert.equal(hub.now.session.view().assistant, 0);
  await waitFor(() => small.win.isVisible(), 3000, 'the small window');
  await soniox.say('When does the museum close?');
  await recorder.press(); // The first shortcut sends; the talk goes on.
  await waitFor(() => service.of('said').length === 1, 8000, 'the message');
  assert.ok(service.of('said')[0].call, 'the assistant knows that it is in a call');
  assert.ok(hub.now && hub.now.id === id, 'it goes on');
  await waitFor(() => router.asked.some((r) => /speech/.test(r.url) && /museum closes at six/.test(r.body)), 8000, 'its answer read aloud');
  await sleep(1500);
  await soniox.say('And on Sunday?');
  await recorder.talk(); // The second ends it, and what was said still goes.
  await waitFor(() => !hub.now && !hub.busy.length, 10_000, 'the end');
  await waitFor(() => service.of('said').length === 2, 8000, 'the last words');
  assert.equal(service.of('said')[1].text, 'And on Sunday?');
  assert.ok(ctx.archive.get(id), 'its sound is kept');

  // The sound goes away in the middle, three ways: nothing ends, it's said, and it comes back.
  const audio = dd.audio;
  const js = (code) => audio.win.webContents.executeJavaScript(code);
  for (const [how, away] of [['the microphone', () => js('micLost = null; dd.send("listen:failed", "The microphone was unplugged.")')], ['frames', () => js('void listen.ctx.suspend()')], ['the sound window', () => audio.win.webContents.forcefullyCrashRenderer()]]) {
    const c = soniox.connections;
    await recorder.talk();
    const r = hub.now;
    await waitFor(() => soniox.connections > c && r.ms() > 300, 8000, 'sound');
    away();
    await waitFor(() => /Nothing is recorded right now/.test(hub.of(r.id).problem), 6000, 'it says so: ' + how);
    const had = r.ms();
    assert.equal(hub.now, r, 'it goes on: ' + how);
    await waitFor(() => r.ms() > had + 500 && !hub.of(r.id).problem, 12_000, 'sound again: ' + how).catch((e) => {
      throw new Error(`${e.message}: ${r.ms()} after ${had}, "${hub.of(r.id).problem}"`);
    });
    recorder.talk();
    await waitFor(() => !hub.now && !hub.busy.length, 10_000, 'the end');
  }

  // Start, stop, start, faster than the microphone opens: the last one counts, and nothing is said to be wrong.
  const told = [], tell = recorder.tell, open = audio.listenStart;
  recorder.tell = (p) => told.push(p.title + ': ' + p.text);
  audio.listenStart = async function (...a) {
    await sleep(500);
    return open.apply(this, a);
  };
  recorder.press();
  await sleep(100);
  recorder.press();
  await sleep(100);
  recorder.press();
  await waitFor(() => hub.now && !hub.now.stopped && hub.now.ms() > 300, 8000, 'the third press records');
  assert.deepEqual(told, []);
  assert.ok(true);
  audio.listenStart = open;
  recorder.tell = tell;
  small.board.act('stop');
  small.board.act('insert'); // Right after Stop: it's kept until the words are in.
  await waitFor(() => !hub.now && !hub.busy.length, 10_000, 'the end');

  // Quitting in the middle: kept, and sent to nobody.
  service.answer = null;
  const n = soniox.connections;
  await recorder.talk();
  await waitFor(() => hub.now && soniox.connections > n && soniox.bytes > 3200, 8000, 'sound');
  const last = hub.now.id;
  await soniox.say('Nobody should get this.');
  const sent = service.of('said').length;
  hub.close(last);
  await sleep(500);
  assert.equal(service.of('said').length, sent, 'it went to nobody');
  assert.match(JSON.stringify(ctx.history.get(last).json.chat), /Nobody should get this/);
  soniox.close();
  router.close();
  await service.stop();
};
