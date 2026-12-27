'use strict';
// Port of LinkClientTest.java: the link against a server that is cut, dead or refusing at every moment
// (docs/PRINCIPLES.md, invariants 1, 7 and 14); and of LinkBreakTest.java: what a review of it broke once.

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { LinkClient, Address, Block, Later, Refused, FileRefused, CALL, T } = require('../src/core/link-client');
const { linkServer, KEY } = require('./support/link-server');
const { waitFor, sleep } = require('../src/core/util');

const DEFAULTS = { ...T };
let server, heard, clients, disk, diskFull, noKeeping, keyStored, hard;

beforeEach(async () => {
  Object.assign(T, DEFAULTS, { AGAIN_MS: [0, 20, 40, 40, 40], ANSWER_MS: [1_000, 2_000, 4_000], GONE_MS: 60, FRESH_MS: 60_000 });
  server = await linkServer();
  heard = [];
  clients = [];
  hard = [];
  disk = '';
  diskFull = noKeeping = false;
  keyStored = true;
});

afterEach(async () => {
  for (const c of clients) c.stop();
  await server.close();
  assert.deepEqual(server.wrong, []);
});

const until = (what, yes) =>
  waitFor(yes, 10_000, what).catch(() => {
    throw new Error('never came: ' + what + '; heard: ' + heard.join(', '));
  });

/** The app as it starts: from what's on the disk. */
function client(link = server.link()) {
  const c = new LinkClient(
    Address.parse(link),
    'linux',
    '4.0.0',
    'Test computer',
    {
      load: () => disk,
      save(state, h) {
        if (diskFull) throw new Error('no space');
        hard.push(h);
        disk = state;
      },
    },
    {
      key: (k) => (heard.push('key ' + k), keyStored),
      welcome: (name, open, accepts) => heard.push('welcome ' + name + ' ' + open + ' ' + accepts),
      connection: (up) => heard.push(up ? 'back' : 'gone'),
      say: (n, to, call, text, at, late) => heard.push((late ? 'late ' : '') + 'say ' + text),
      async insert(n, to, title, text) {
        await null; // As the real one: kept a moment later.
        if (noKeeping) {
          heard.push('insert failed');
          return false;
        }
        heard.push('insert ' + title + ': ' + text);
        return true;
      },
      done: (to) => heard.push('done ' + to),
      failed: (to, why) => heard.push('failed ' + to + ': ' + why),
      state: (to, what) => heard.push('state ' + what),
      arrived: (said) => heard.push('arrived ' + said.text),
      stays: (said, made, why) => (heard.push('stays ' + said.text + ': ' + why), !noKeeping),
      meeting: (id, why) => heard.push(why === null ? 'there ' + id : 'not there ' + id + ': ' + why),
      page: () => {},
    },
  );
  clients.push(c);
  return c;
}

const said = (c, id, call, text, ...missed) => c.said(id, call ? 'call' : 'dictation', call, text, 5, missed, null, null, true);
const loose = (c, id, text) => c.said(id, 'dictation', '', text, 5, [], null, null, false);
/** "2 'Two is', 3 null": the items a frame says weren't heard to the end. */
const missed = (f) => (f.missed || []).map((m) => m.n + ' ' + (m.upTo === null ? 'null' : "'" + m.upTo + "'")).join(', ');
const count = (what) => heard.filter((h) => h === what).length;
const starts = (what) => heard.filter((h) => h.startsWith(what)).length;

test('aLinkIsReadAsItIsPasted', () => {
  const a = Address.parse(' https://Example.org/ada/#k-1_x \n');
  assert.equal(a.socket(), 'wss://Example.org/ada/v1/ws');
  assert.equal(a.file('f1'), 'https://Example.org/ada/v1/files/f1');
  assert.equal(a.key, 'k-1_x');
  assert.equal(Address.parse('dictate-delegate://example.org/#abc').base, 'https://example.org');
  for (const no of ['https://example.org/', 'https://example.org/#', 'example.org#abc']) assert.equal(Address.parse(no), null);
  assert.equal(Address.parse('http://example.org/#abc').safe(), false);
  assert.ok(Address.parse('http://127.0.0.1:9/#abc').safe());
  assert.equal(Address.parse('http://127.0.0.1.example.org/#abc').safe(), false, 'a name that only starts like this device');
  assert.equal(Address.parse('https://example.org@evil.example/#abc'), null, 'a login in the address hides the host');
});

test('aCallFromStartToEnd', async () => {
  const c = client();
  c.callStarted('call-0001', 1);
  said(c, 'said-0001', 'call-0001', 'Hello');
  await server.until('said Hello');
  const one = server.item('say', 'said-0001', 'call-0001', 'One.'),
    two = server.item('say', 'said-0001', 'call-0001', 'Two is longer.'),
    three = server.item('say', null, 'call-0001', 'News.');
  server.item('done', 'said-0001', null, null);
  await until('done', () => heard.includes('done said-0001'));
  c.reading(one);
  c.heard(one);
  c.reading(two);
  said(c, 'said-0002', 'call-0001', 'Wait', { n: two, upTo: 'Two is' });
  c.callEnded('call-0001', 9, []);
  c.release(CALL);
  await server.until('call ended');
  assert.deepEqual(server.story(), ['call started', 'said Hello', 'heard [1]', 'said Wait', 'call ended']);
  assert.equal(missed(server.of('said')[1]), "2 'Two is'");
  const end = server.of('call')[1];
  assert.equal(end.at, 9);
  assert.equal(missed(end), three + " ''", 'each item is told of once');
  assert.deepEqual(heard.filter((h) => !h.startsWith('arrived')), ['welcome Ada https://example.org/chat files,report,data,meeting', 'say One.', 'say Two is longer.', 'say News.', 'done said-0001']);
});

test('cutAtEveryFrameNothingIsLostOrTwice', async () => {
  for (let at = 0; at < 6; at++)
    for (const before of [true, false]) {
      await server.close();
      server = await linkServer();
      disk = '';
      heard.length = 0;
      let seen = 0;
      server[before ? 'cutBefore' : 'cutAfter'] = () => seen++ === at;
      server.onTaken = (f) => {
        if (f.t !== 'said') return;
        server.item('say', f.id, 'call-0001', 'Re ' + f.text);
        server.item('done', f.id, null, null);
      };
      const c = client();
      c.callStarted('call-0001', 1);
      said(c, 'said-0001', 'call-0001', 'A');
      said(c, 'said-0002', 'call-0001', 'B');
      const where = 'cut ' + before + ' ' + at;
      await until('both answers, ' + where, () => count('say Re A') === 1 && count('say Re B') === 1 && count('done said-0002') === 1);
      c.callEnded('call-0001', 2, []);
      c.release(CALL);
      await server.until('call ended');
      assert.deepEqual(server.story(), ['call started', 'said A', 'said B', 'call ended'], where);
      assert.equal(count('say Re A') + count('say Re B'), 2);
      assert.equal(missed(server.of('call')[1]), "1 '', 3 ''");
      c.stop();
      assert.deepEqual(server.wrong, []);
    }
});

test('aConnectionThatOpensAndIsNeverWelcomedIsGivenUpSoon', async () => {
  server.mute = true;
  const c = client();
  c.callStarted('call-0001', 1);
  said(c, 'said-0001', 'call-0001', 'Hello');
  await sleep(500); // Long enough to be open, its hello lost.
  server.mute = false;
  await c.await('said-0001', 8_000, 8_000); // Opening one may take 15 s.
  assert.deepEqual(server.story(), ['call started', 'said Hello']);
});

test('aServerThatPlaysDeadIsNoticedAndTheMessageGoesOnTheNextConnection', async () => {
  const c = client();
  c.callStarted('call-0001', 1);
  await server.until('call started');
  server.mute = true;
  said(c, 'said-0001', 'call-0001', 'Hello');
  await until('noticed', () => !c.connected());
  server.mute = false;
  await c.await('said-0001', 10_000, 10_000);
  assert.deepEqual(server.story(), ['call started', 'said Hello']);
});

test('aConnectionThatDiesAfterItAnsweredAPingIsNoticedToo', async () => {
  T.PING_MS = 50;
  const c = client();
  c.hold('test', 0);
  await until('up', () => c.connected());
  await sleep(200); // Only pings and their answers.
  server.mute = true;
  await until('noticed', () => !c.connected());
});

test('anotherNetworkConnectsAnewAtOnce', async () => {
  T.AGAIN_MS = [0, 60_000];
  T.GONE_MS = 3_000;
  const c = client();
  c.hold('test', 0);
  await until('up', () => c.connected());
  c.networkChanged();
  await until('again', () => server.connections === 2 && c.connected());
  assert.equal(count('gone'), 0, "a short drop isn't worth a word");
});

test('theAppStoppedInACallSendsWhatItHadAndThatItsOver', async () => {
  const c = client();
  c.callStarted('call-0001', 1);
  said(c, 'said-0001', 'call-0001', 'Hello');
  await c.await('said-0001', 5_000, 5_000);
  const one = server.item('say', 'said-0001', 'call-0001', 'One.'),
    two = server.item('say', 'said-0001', 'call-0001', 'Two.');
  await until('both', () => heard.includes('say Two.'));
  c.reading(one);
  await until('noted', () => disk.includes('"upTo":null'));
  server.down = true;
  server.cut();
  said(c, 'said-0002', 'call-0001', 'Not there yet');
  c.stop(); // Killed: the rest is what's on the disk.
  server.down = false;
  const again = client();
  again.callLost();
  await server.until('call ended');
  assert.deepEqual(server.story(), ['call started', 'said Hello', 'said Not there yet', 'call ended']);
  const end = server.of('call')[1];
  assert.equal(end.at, null);
  assert.equal(missed(end), one + ' null, ' + two + " ''", "how far the one being read came isn't known");
  assert.equal(count('say Two.'), 1, 'nothing comes twice after a restart');
});

test('aCallThatNeverReachedAnyoneIsNotTold', async () => {
  server.down = true;
  const c = client();
  c.callStarted('call-0001', 1);
  await until('gone', () => heard.includes('gone'));
  assert.equal(c.callEnded('call-0001', 2, []), '');
  c.release(CALL);
  assert.equal(c.pending(), false);
});

test('withoutAConnectionItWaitsAndGoesByItself', async () => {
  server.down = true;
  const c = client();
  c.callStarted('call-0001', 1);
  said(c, 'said-0001', 'call-0001', 'Hello');
  await assert.rejects(c.await('said-0001', 50, 10_000), Later);
  await until('said why', () => c.gone() && c.why());
  server.down = false;
  await until('arrived', () => heard.includes('arrived Hello'));
  await until('back', () => heard.includes('back'));
  assert.deepEqual(server.story(), ['call started', 'said Hello']);
});

test('aRefusedMessageIsBackInYourHandsWithWhatItToldOf', async () => {
  const c = client();
  c.callStarted('call-0001', 1);
  await server.until('call started');
  const n = server.item('say', null, 'call-0001', 'News.');
  await until('news', () => heard.includes('say News.'));
  server.refuse = (f) => (f.t === 'said' ? 'the disk is full' : null);
  said(c, 'said-0001', 'call-0001', 'Hello', { n, upTo: '' });
  await assert.rejects(c.await('said-0001', 5_000, 5_000), (ex) => ex instanceof Refused && ex.message === 'the disk is full');
  c.back('said-0001');
  server.refuse = () => null;
  said(c, 'said-0002', 'call-0001', 'Hello again', { n, upTo: '' });
  await server.until('said Hello again');
  assert.equal(server.of('said')[0].missed.length, 1);
  assert.equal(starts('stays'), 0, 'nobody made a note of words the call still has');
});

test('thereBeforeAnyoneWaitedItIsSentOnceAndNobodyWaits', async () => {
  const c = client();
  c.callStarted('call-0001', 1);
  said(c, 'said-0001', 'call-0001', 'Hello');
  await until('got', () => !disk.includes('Hello'));
  c.said('said-0001', 'call', 'call-0001', 'Hello', 5, [], null, null, false);
  const before = Date.now();
  await c.await('said-0001', 5_000, 5_000);
  assert.ok(Date.now() - before < 1_000, 'no wait');
  assert.equal(server.frames.filter((f) => f.t === 'said').length, 1);
  assert.equal(count('arrived Hello'), 0, 'whoever sent it tells of it');
});

test('aRefusalNobodyWaitedForYetIsStillTold', async () => {
  server.refuse = () => 'no';
  const c = client();
  said(c, 'said-0001', '', 'Kept');
  loose(c, 'said-0002', 'Not kept');
  c.report('report-01', 'It broke', null);
  await until('all refused', () => server.frames.some((f) => f.t === 'report'));
  await sleep(200);
  for (const id of ['said-0001', 'said-0002', 'report-01']) await assert.rejects(c.await(id, 1_000, 1_000), Refused, id);
});

test('refusedWithNobodyWaitingBecomesANoteAndStaysUntilThatIsStored', async () => {
  server.refuse = (f) => (f.t === 'said' ? 'no' : null);
  noKeeping = true;
  const c = client();
  said(c, 'said-0001', '', 'Hello');
  c.leaveIt('said-0001');
  await until('asked to keep it', () => heard.includes('stays Hello: no'));
  assert.ok(disk.includes('said-0001'), "still there when it couldn't be kept");
  noKeeping = false;
  assert.ok(await c.giveUp('the link was forgotten', 'no answer comes'));
  assert.ok(!disk.includes('said-0001'));
});

test('tooOldToGoByItself', async () => {
  T.FRESH_MS = 100;
  server.down = true;
  const c = client();
  c.callStarted('call-0001', 1);
  said(c, 'said-0001', 'call-0001', 'Hello');
  c.leaveIt('said-0001'); // Nobody waits for it any more.
  await sleep(200);
  assert.equal(starts('stays'), 0, 'not while the call is on');
  c.callEnded('call-0001', 2, []);
  c.release(CALL);
  await until('a note', () => heard.includes('stays Hello: '));
  server.down = false;
  await c.flush(5_000);
  await server.until('call ended');
  assert.deepEqual(server.story(), ['call started', 'call ended']);
});

test('aKeyThatIsNoLongerAcceptedIsTriedOnInACallAndSaysWhy', async () => {
  const c = client(server.link().replace(KEY, 'old'));
  c.callStarted('call-0001', 1);
  await until('why', () => c.block() === Block.KEY);
  server.key = 'old';
  await server.until('call started');
});

test('anotherVersionSaysItsReason', async () => {
  server.refuseVersion = true;
  const c = client();
  c.hold('test', 0);
  await until('why', () => c.block() === Block.VERSION);
  assert.equal(c.why(), 'it speaks version 2');
});

test('takenOverByAnotherDeviceItWaitsUntilYouDoSomething', async () => {
  const c = client();
  c.hold('test', 0);
  await until('up', () => c.connected());
  server.replace();
  await until('replaced', () => c.block() === Block.REPLACED);
  await sleep(300);
  assert.equal(server.connections, 1);
  said(c, 'said-0001', '', 'Hello');
  await server.until('said Hello');
});

test('anotherMailboxNeverBringsTheOldAnswers', async () => {
  const c = client();
  said(c, 'said-0001', '', 'Hello');
  await c.await('said-0001', 5_000, 5_000);
  assert.ok(c.awaits());
  server.item('insert', null, null, 'old');
  await until('old', () => heard.includes('insert : old'));
  server.box = 'box-2';
  server.item('say', null, null, 'from before');
  await until('read', () => heard.includes('say from before'));
  server.cut();
  await until('said so', () => starts('failed said-0001') > 0);
  await until('over', () => !c.awaits());
  assert.equal(count('say from before'), 1);
});

test('aFullDiskIsSaidAndTheMessageCanGoWithoutIt', async () => {
  const c = client();
  c.hold('test', 0);
  await until('up', () => c.connected());
  diskFull = true;
  assert.throws(() => said(c, 'said-0001', '', 'Hello'), /no space/);
  loose(c, 'said-0001', 'Hello');
  await c.await('said-0001', 5_000, 5_000);
  assert.deepEqual(server.story(), ['said Hello']);
});

test('nobodyNeedsItAndItCloses', async () => {
  const c = client();
  said(c, 'said-0001', '', 'Hello');
  await server.until('said Hello');
  await until('held for the answer', () => c.awaits());
  assert.ok(server.connected());
  server.item('insert', 'said-0001', null, 'Text', { title: 'Title' });
  server.item('done', 'said-0001', null, null);
  await until('closed', () => !c.connected());
  assert.equal(c.gone(), false, 'closing it is no failure');
  assert.ok(heard.includes('insert Title: Text'));
});

test('aTextThatCouldntBeStoredComesAgainOnTheNextConnection', async () => {
  noKeeping = true;
  const c = client();
  c.hold('test', 0);
  await until('up', () => c.connected());
  server.item('insert', null, null, 'Text');
  await until('asked', () => c.awaits());
  noKeeping = false;
  server.cut(); // On the next connection, if not sooner.
  await until('stored', () => heard.includes('insert : Text'));
  await sleep(100);
  assert.equal(count('insert : Text'), 1);
});

test('reportsAndDataAndFiles', async () => {
  const c = client();
  await c.upload('file-0001', Buffer.from([1, 2, 3]), 'image/jpeg');
  assert.deepEqual([...server.files.get('file-0001')], [1, 2, 3]);
  const large = Buffer.alloc(300_000, 7);
  await c.upload('file-0003', large, 'audio/flac');
  assert.ok(server.files.get('file-0003').equals(large));
  c.report('report-01', 'It broke', [{ file: 'file-0001', name: 'a.jpg', type: 'image/jpeg' }]);
  c.data('data-0001', { v: 1, events: [{ kind: 'alive' }] });
  await c.await('data-0001', 5_000, 5_000);
  assert.deepEqual(server.story(), ['report', 'data']);
  server.key = 'taken back';
  await assert.rejects(c.upload('file-0002', Buffer.alloc(1), 'image/jpeg'), (ex) => ex instanceof FileRefused && ex.status === 401);
});

test('anAssistantThatPausesIsWaitedForAlsoAcrossARestart', async () => {
  const c = client();
  said(c, 'said-0001', '', 'Hello');
  c.hold('test', 0);
  await until('there', () => c.awaits());
  server.state('said-0001', 'delivered');
  server.state('said-0001', 'waiting', 'usage limit until 15:00');
  await until('it waits', () => c.waits('said-0001') === 'usage limit until 15:00');
  await until('written down', () => disk.includes('usage limit'));
  c.stop();
  const d = client();
  assert.equal(d.waits('said-0001'), 'usage limit until 15:00');
  d.hold('test', 0);
  await until('connected', () => d.connected());
  server.state('said-0001', 'delivered');
  await until('it goes on', () => d.waits('said-0001') === null);
  server.state('said-0001', 'waiting');
  await until('waits again', () => d.waits('said-0001') === '');
  server.item('done', 'said-0001', null, '');
  await until('answered', () => count('done said-0001') === 1 && !d.awaits());
  assert.equal(d.waits('said-0001'), null);
});

test('aMessageRefusedForNowGoesAgainWithItsIdOnTheSameConnection', async () => {
  const busy = (f) => (f.t === 'said' ? 'busy' : null);
  server.refuseAgain = true;
  const c = client();
  for (const keep of [true, false]) {
    server.refuse = busy;
    const id = 'said-000' + keep;
    c.hold('test', 0);
    c.said(id, 'dictation', '', 'Hello', 5, [], null, null, keep);
    await assert.rejects(c.await(id, 5_000, 5_000), Refused);
    c.back(id);
    server.refuse = () => null;
    c.said(id, 'dictation', '', 'Hello', 5, [], null, null, keep);
    await c.await(id, 5_000, 5_000);
  }
  assert.equal(server.of('said').length, 2);
  assert.equal(server.connections, 1);
});

test('anInvitationsNewKeyIsStoredFirstAndUsedFromTheNextConnectionOn', async () => {
  server.newKey = 'the-new-one';
  const c = client();
  c.hold('test', 0);
  await until('connected', () => c.connected());
  assert.equal(heard[0], 'key the-new-one');
  assert.equal(server.key, KEY, 'not used yet');
  server.cut();
  await until('again', () => server.connections === 2 && c.connected());
  assert.equal(server.key, 'the-new-one');
  assert.equal(starts('key'), 1);
});

test('aNewKeyThatCantBeStoredLeavesTheInvitationInUse', async () => {
  server.newKey = 'the-new-one';
  keyStored = false;
  const c = client();
  c.hold('test', 0);
  await until('connected', () => c.connected());
  server.cut();
  await until('again', () => server.connections === 2 && c.connected());
  assert.equal(server.key, KEY);
  assert.equal(starts('key'), 2, 'offered again');
});

test('anInvitationUsedElsewhereIsNotAccepted', async () => {
  const c = client();
  server.key = 'taken-by-another';
  c.hold('test', 0);
  await until('why', () => c.block() === Block.KEY);
});

// ------------------------------------------------------------------ LinkBreakTest

const slow = (kind, ms) => async (f) => {
  if (f.t === kind) await sleep(ms);
  return false;
};

test('aSlowUploadGetsThereInTheEnd', async () => {
  server.cutBefore = slow('report', 1_500); // Longer than the first limit: the limit grows, so it gets there.
  const c = client();
  c.report('report-0001', 'big', null);
  await c.await('report-0001', 8_000, 8_000);
});

test('yourWordsDontWaitBehindIt', async () => {
  server.cutBefore = slow('data', 1_500);
  const c = client();
  c.data('data-000001', { events: [] });
  c.await('data-000001', 60_000, 60_000).catch(() => {});
  said(c, 'msg-000001', '', 'My words');
  await c.await('msg-000001', 8_000, 8_000);
});

/** Cuts once, after the message was taken. */
function cutOnce(down = false) {
  let cut = false;
  server.cutAfter = (f) => {
    if (cut || f.t !== 'said') return false;
    server.down = down;
    return (cut = true);
  };
}

test('doneBeforeGotLeavesNothingAwaited', async () => {
  const c = client();
  server.onTaken = (f) => f.t === 'said' && server.item('done', f.id, null, null);
  cutOnce();
  said(c, 'msg-000001', '', 'Hello');
  await c.await('msg-000001', 10_000, 10_000);
  await until('done', () => heard.includes('done msg-000001'));
  await sleep(300);
  assert.equal(c.awaits(), false, 'still awaits an answer that was there');
});

test('failedBeforeGot', async () => {
  const c = client();
  server.onTaken = (f) => f.t === 'said' && server.put({ t: 'failed', to: f.id, why: 'limit', again: false });
  cutOnce();
  said(c, 'msg-000001', '', 'Hello');
  await c.await('msg-000001', 0, 1).catch(() => {});
  await until('failed', () => heard.includes('failed msg-000001: limit'));
  assert.ok(heard.indexOf('arrived Hello') >= 0 && heard.indexOf('arrived Hello') < heard.indexOf('failed msg-000001: limit'));
});

test('callingAgainBeforeTheEndWasTold', async () => {
  const c = client();
  c.callStarted('call-A', 1);
  await server.until('call started');
  const n = server.item('say', null, 'call-A', 'Half heard answer');
  await until('say', () => heard.includes('say Half heard answer'));
  c.reading(n);
  c.callStarted('call-B', 2);
  c.callEnded('call-A', 3, [{ n, upTo: 'Half' }]);
  await until('the end of call A', () => server.of('call').some((f) => f.call === 'call-A' && f.state === 'ended'));
});

test('yourWordsStaySafeFromAPowerCut', async () => {
  const c = client();
  c.hold('x', 0);
  await until('up', () => c.connected());
  server.cutBefore = slow('said', 700);
  hard.length = 0;
  said(c, 'msg-000001', '', 'Hello');
  await sleep(300);
  assert.equal(hard.at(-1), true, "the last file on the disk isn't synced");
});

test('aBrokenStateFileIsGotOver', async () => {
  disk = '\0\0\0\0\0\0\0\0';
  const c = client();
  assert.ok(c.broken, 'told as lost');
  c.hold('test', 0);
  await until('connected', () => c.connected());
  assert.equal(client().broken, null, 'written anew');
});

test('aTextThatCantBeStoredDoesntStopTheCall', async () => {
  noKeeping = true;
  T.AGAIN_MS = [0, 100, 200, 500, 1000];
  const c = client();
  c.callStarted('call-A', 1);
  await server.until('call started');
  server.item('insert', null, null, 'a text');
  await until('tried', () => heard.includes('insert failed'));
  server.item('say', null, 'call-A', 'An answer after it');
  await until('the answer', () => heard.includes('say An answer after it'));
  assert.equal(server.connections, 1, 'not dropped over it');
  // The app is stopped before it could be kept: it comes again, the answer doesn't.
  c.stop();
  noKeeping = false;
  const again = client();
  again.hold('look', 0);
  await until('kept in the end', () => heard.includes('insert : a text'));
  await until('nothing owed', () => !again.awaits());
  assert.equal(count('say An answer after it'), 1);
});

test('aTextIsTriedAgainOnceTheresRoom', async () => {
  noKeeping = true;
  T.KEEP_AGAIN_MS = 200;
  const c = client();
  c.hold('look', 0);
  await until('up', () => c.connected());
  server.item('insert', null, null, 'a text');
  await until('tried', () => heard.includes('insert failed'));
  noKeeping = false;
  await until('kept', () => heard.includes('insert : a text'));
  await until('nothing owed', () => !c.awaits());
});

test('aReplacedLinkSaysWhatWontBeAnswered', async () => {
  const c = client();
  said(c, 'msg-000001', '', 'Hello');
  await c.await('msg-000001', 5_000, 5_000);
  assert.ok(c.awaits());
  assert.ok(await c.giveUp('its link was changed', 'its link was changed'));
  assert.ok(heard.includes('failed msg-000001: its link was changed'));
});

test('theEndOfACallSaysHowLongItWaits', async () => {
  T.FRESH_MS = 300;
  const c = client();
  c.callStarted('call-A', 1);
  await server.until('call started');
  server.down = true;
  server.cut();
  c.callEnded('call-A', 2, []);
  c.release(CALL);
  await sleep(500);
  assert.ok(c.pending());
  assert.ok(c.waiting() >= 400, 'the outbox tries the rarer the longer it takes');
});

test('newsFromBeforeYourWaitingMessageIsLate', async () => {
  const c = client();
  c.callStarted('call-A', 1);
  await server.until('call started');
  server.item('say', null, 'call-A', 'Live news');
  await until('live', () => heard.includes('say Live news'));
  server.down = true;
  server.cut();
  await until('noticed', () => !c.connected());
  server.item('say', null, 'call-A', 'Old news');
  said(c, 'msg-000001', 'call-A', 'What about now?');
  server.down = false;
  await until('came', () => heard.includes('late say Old news'));
  await server.until('said What about now?');
});

test('newsFromAShortCutStillPlays', async () => {
  const c = client();
  c.callStarted('call-A', 1);
  await server.until('call started');
  server.down = true;
  server.cut();
  server.item('say', null, 'call-A', 'News');
  server.down = false;
  await until('came', () => heard.includes('say News'));
});

test('anOldMessageDoesntGoWithTheNextCall', async () => {
  T.FRESH_MS = 200;
  server.down = true;
  const c = client();
  c.callStarted('call-A', 1);
  said(c, 'msg-000001', 'call-A', 'Old words');
  await assert.rejects(c.await('msg-000001', 50, 50), Later);
  c.stop();
  await sleep(300);
  server.down = false;
  const d = client();
  d.callStarted('call-B', 2);
  await until('yours again', () => starts('stays Old words') > 0);
  await server.until('call ended');
  await server.until('call started');
  assert.equal(server.of('said').length, 0);
});

test('doneBeforeTheNextTryLeavesNothingAwaited', async () => {
  const c = client();
  cutOnce(true);
  loose(c, 'msg-000001', 'Hello');
  await assert.rejects(c.await('msg-000001', 200, 5_000), Later);
  server.item('insert', 'msg-000001', null, 'The text');
  server.item('done', 'msg-000001', null, null);
  server.down = false;
  c.hold('send', 5_000);
  await until('done', () => heard.includes('done msg-000001'));
  loose(c, 'msg-000001', 'Hello');
  await c.await('msg-000001', 5_000, 5_000);
  await sleep(200);
  assert.equal(c.awaits(), false);
  await c.giveUp('changed', 'changed');
  assert.equal(starts('failed msg-000001'), 0);
});

test('anUnkeptTextIsntLetGoInSilence', async () => {
  noKeeping = true;
  const c = client();
  c.hold('x', 0);
  await until('up', () => c.connected());
  server.item('insert', null, null, 'a text');
  await until('tried', () => heard.includes('insert failed'));
  await until('owed', () => c.awaits());
  noKeeping = false;
  const gone = await c.giveUp('changed', 'changed');
  assert.ok(!gone || heard.includes('insert : a text'));
});

test('aFreshMessageIsntTriedAtTheOldOnesPace', () => {
  server.down = true;
  disk = JSON.stringify({ box: 'box-1', after: 0, call: '', frames: [{ f: { t: 'heard', id: 'heard-0001', ns: [1] }, made: Date.now() - 5 * 3600_000, went: false }] });
  const c = client();
  said(c, 'msg-000001', 'call-A', 'Now');
  assert.ok(c.waiting() / 4 <= 5 * 60_000);
});

test('dontSendOnAMessageThatIsThere', async () => {
  const c = client();
  c.hold('x', 0);
  await until('up', () => c.connected());
  cutOnce(true);
  said(c, 'msg-000001', 'call-A', 'Hello');
  await server.until('said Hello');
  await assert.rejects(c.await('msg-000001', 100, 1_000), Later);
  assert.ok(c.mayBeThere('msg-000001'));
  c.take('msg-000001');
  server.down = false;
  server.item('done', 'msg-000001', null, null);
  await until('done', () => heard.includes('done msg-000001'));
  assert.ok(heard.includes('arrived Hello'), 'nobody hears that it was there');
});

test('aRefusedMessageBecomesANoteOnceTheresRoom', async () => {
  T.KEEP_AGAIN_MS = 200;
  noKeeping = true;
  server.refuse = (f) => (f.t === 'said' ? 'no' : null);
  const c = client();
  said(c, 'msg-000001', '', 'Hello');
  c.leaveIt('msg-000001');
  await until('asked', () => starts('stays Hello') > 0);
  noKeeping = false;
  heard.length = 0;
  await until('asked again', () => starts('stays Hello') > 0);
  await until('let go', () => !c.has('msg-000001'));
});

// Its timer would go off a minute later, on a connection another file may be using by then.
test('aFileAnsweredBeforeItsLastPieceIsConfirmedLeavesNoTimer', async (t) => {
  const http = require('http'), { EventEmitter } = require('events'), { request } = http, { setTimeout: set, clearTimeout: clear } = globalThis, timers = new Set();
  t.after(() => {
    http.request = request;
    Object.assign(globalThis, { setTimeout: set, clearTimeout: clear });
  });
  let ended = false;
  http.request = () =>
    Object.assign(new EventEmitter(), {
      destroy() {},
      write(piece, done) {
        this.emit('response', Object.assign(new EventEmitter(), { statusCode: 201, resume() {} }));
        setImmediate(done);
      },
      end: () => (ended = true),
    });
  globalThis.setTimeout = (...a) => {
    const x = set(...a);
    timers.add(x);
    return x;
  };
  globalThis.clearTimeout = (x) => (timers.delete(x), clear(x));
  await LinkClient.prototype.upload.call({ address: { key: 'k', file: () => 'http://127.0.0.1:9/v1/files/f' } }, 'f', Buffer.from('JPG'), 'image/jpeg');
  for (let i = 0; i < 20 && !ended; i++) await new Promise(setImmediate);
  await new Promise(setImmediate);
  const left = timers.size;
  for (const x of timers) clear(x);
  assert.ok(ended);
  assert.equal(left, 0);
});
