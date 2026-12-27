'use strict';
// One start of this version on the data folder 1.2.0 left. Run by scripts/upgrade.js, which gives:
// DD_STEP (first: right after the update; killed: the app is killed while it records; again: a later start, after going back to 1.2.0 and
// forward again), DD_BEFORE (what 1.2.0 showed), DD_REPORT (what is seen here), DD_LINK_PORT.

const assert = require('assert/strict');
const fs = require('fs');
const { fakeLink } = require('../support/fake-link');
const { fakeSoniox, fakeOpenRouter } = require('../support/fake-speech');
const { waitFor, sleep } = require('../../src/core/util');

module.exports = async function (dd) {
  const { ctx, hub, recorder, small } = dd, first = process.env.DD_STEP === 'first';
  const before = JSON.parse(fs.readFileSync(process.env.DD_BEFORE, 'utf8'));
  const router = await fakeOpenRouter({ transcript: () => 'Said before the update.' }), soniox = await fakeSoniox();
  Object.assign(process.env, { DD_OPENROUTER_URL: router.url, DD_SONIOX_URL: soniox.url });
  const link = await fakeLink({ port: Number(process.env.DD_LINK_PORT), answer: (f, s) => (s.say('At ten.', { to: f.id }), s.done(f.id)) });
  link.box = `box-${process.env.DD_LINK_PORT}-${process.env.DD_STEP}`;
  const links = require('../../src/core/link');
  if (process.env.DD_STEP === 'damaged') {
    // The settings file was cut off: the app starts, says so, and has the ones of the start before.
    assert.ok(ctx.prefs.broken, 'it noticed');
    assert.equal(ctx.prefs.get('hotkey', ''), process.env.DD_LAST === 'gone' ? '' : 'Control+Shift+D');
    assert.ok(ctx.history.all().length > 5, 'the recordings are there');
    fs.writeFileSync(process.env.DD_REPORT, '{}');
    router.close();
    soniox.close();
    return link.stop();
  }
  if (process.env.DD_STEP === 'killed') {
    const n = soniox.connections;
    await recorder.press();
    await waitFor(() => soniox.connections > n && soniox.bytes > 3200, 8000, 'sound at the live service');
    small.board.act('choose', 0);
    await soniox.say('This was heard.');
    await waitFor(() => JSON.stringify(hub.of(hub.now.id).chat.json()).includes('This was heard.'), 3000, 'the words');
    await sleep(3000); // They are saved as it goes on, and more is said that nobody wrote down.
    fs.writeFileSync(process.env.DD_REPORT, JSON.stringify({ id: hub.now.id }));
    process.kill(process.pid, 'SIGKILL');
  }
  try {
    // ---------------------------------------------------- what was set and saved
    for (const [k, v] of Object.entries(before.keys)) assert.equal(ctx.vault.get(k), v, 'key ' + k);
    // historyRevision: 1.2.0's own counter, which goes up as it is used.
    const prefs = ctx.prefs.all();
    const other = Object.keys(before.prefs).filter((k) => k !== 'historyRevision' && JSON.stringify(prefs[k]) !== JSON.stringify(before.prefs[k]));
    assert.deepEqual(other.map((k) => [k, before.prefs[k], prefs[k]]), [], 'settings that changed');
    assert.equal(ctx.prefs.get('hotkey', ''), 'Control+Shift+D');
    assert.equal(ctx.prefs.get('callHotkey', ''), 'Control+Alt+Shift+D');
    assert.equal(ctx.profile.words().length ?? 0, 3, 'the words');
    assert.equal(ctx.templates.all().filter((t) => ['Offer', 'Übergabe'].includes(t.name)).length, 2, 'the templates');

    // ---------------------------------------------------- every note, as it was
    for (const n of before.notes) {
      const now = ctx.history.get(n.id);
      assert.ok(now, 'note ' + n.id);
      assert.equal(now.json.text, n.text);
      assert.ok(n.status !== 'complete' || hub.of(n.id).chat.items.length > 0, 'it opens as a chat: ' + n.id);
      if (ctx.archive.get(n.id)) assert.ok(fs.statSync(ctx.archive.get(n.id)).size > 1000);
    }
    assert.ok(before.notes.some((n) => ctx.archive.get(n.id)), 'sound that was kept is still there');

    // ---------------------------------------------------- what 1.2.0 kept beside the notes
    const all = () => ctx.history.all().map((n) => n.json), has = (t) => all().filter((n) => JSON.stringify(n).includes(t));
    await waitFor(() => has('Good morning everybody.').length === 1, 8000, 'the transcript');
    // The dictation 1.2.0 was closed in, one from a call, and a call it was closed in.
    await waitFor(() => has('Said before the update.').length === (first ? 3 : 4), 30_000, 'the sound that waited, written down').catch((e) => {
      throw new Error(e.message + ': ' + has('Said before the update.').length + ' ' + JSON.stringify(all().filter((n) => n.interrupted)) + ctx.prefs.get('oldTaken'));
    });
    if (!first) {
      await waitFor(() => has('This was heard.').some((n) => JSON.stringify(n).includes('Said before the update.')), 15_000, 'the recording it was killed in, with the rest from its sound').catch((e) => {
        throw new Error(e.message + ': ' + JSON.stringify(has('This was heard.')));
      });
      assert.equal(has('This was heard.')[0].interrupted, true, 'and it says that it broke off');
    }
    assert.equal(link.of('said').length, 0, 'nothing of it goes to anybody by itself');

    // ---------------------------------------------------- the assistant
    assert.equal(links.host(ctx, 0), before.link.host.replace(/:\d+$/, ''));
    await links.test(ctx, 0);
    assert.match(links.line(ctx, 0), /Alfred/);

    // ---------------------------------------------------- and it works
    ctx.vault.set('sonioxKey', 'test'); // A key added after the update.
    const n = soniox.connections;
    await recorder.press();
    await waitFor(() => soniox.connections > n && soniox.bytes > 3200, 8000, 'sound at the live service');
    const id = hub.now.id;
    small.board.act('choose', 0);
    const words = first ? 'When is the viewing?' : 'And the one after it?';
    await soniox.say(words);
    small.board.act('stop');
    await waitFor(() => link.of('said').some((f) => f.text === words), 10_000, 'at the assistant');
    await waitFor(() => JSON.stringify(hub.of(id).chat.json()).includes('At ten.'), 8000, 'its answer');
    await waitFor(() => !hub.now && !hub.busy.length, 8000, 'the end');
    await sleep(300);
    const own = [router.url, soniox.url, '127.0.0.1:' + process.env.DD_LINK_PORT].map((u) => u.replace(/^\w+:\/\//, '').replace(/\/.*/, ''));
    const elsewhere = [...new Set((global.__hosts || []).filter((h) => !own.includes(h.replace('localhost', '127.0.0.1'))))];
    assert.deepEqual(elsewhere, [], 'nobody else was contacted');
    fs.writeFileSync(process.env.DD_REPORT, JSON.stringify({ version: ctx.version, notes: all().sort((a, b) => a.id.localeCompare(b.id)), ids: all().map((x) => x.id).sort(), made: id }, null, 1));
  } finally {
    router.close();
    soniox.close();
    await link.stop();
  }
};
