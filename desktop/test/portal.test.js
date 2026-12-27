'use strict';
// The portals' protocol against a stand-in desktop.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Portal, trigger, KEY } = require('../src/platform/portal');
const { Writer, Reader, V } = require('../src/platform/dbus');
const EventEmitter = require('events');

test('aShortcutInTheWordsOfTheDesktops', () => {
  assert.equal(trigger('Super+Shift+D'), 'LOGO+SHIFT+d');
  assert.equal(trigger('Control+Alt+Space'), 'CTRL+ALT+space');
  assert.equal(trigger('F9'), 'F9');
});

test('whatIsWrittenIsReadAgain', () => {
  const sig = '(oa(sa{sv})sa{sv}bxd)', value = ['/a', [['one', { a: V('s', 'ä'), b: V('u', 7) }], ['two', {}]], 'x', { c: V('a{sv}', { d: V('b', true) }) }, true, -5, 1.5];
  const w = new Writer();
  w.put('y', 1);
  w.put(sig, value);
  const r = new Reader(Buffer.from(w.b));
  r.get('y');
  assert.deepEqual(r.get(sig), ['/a', [['one', { a: 'ä', b: 7 }], ['two', {}]], 'x', { c: { d: true } }, true, -5, 1.5]);
});

/** A desktop that answers each request as told: answers[method](args) → [code, results]. */
function desktop(answers) {
  const bus = new EventEmitter(), calls = [];
  Object.assign(bus, { name: ':1.23', dead: false, match: async () => {}, property: async (_b, _p, i) => (answers[i.split('.').pop()] ? 2 : Promise.reject(new Error('none'))) });
  bus.call = async (to, path, iface, method, sig, args) => {
    calls.push([method, args]);
    const options = args && args[args.length - 1];
    if (!options || !options.handle_token) return [];
    const [code, results] = answers[method] ? answers[method](args) : [0, {}];
    setImmediate(() => bus.emit('signal', { member: 'Response', path: '/org/freedesktop/portal/desktop/request/1_23/' + options.handle_token.value, args: [code, results] }));
    return [];
  };
  const portal = new Portal({ appId: 'app.test', open: async () => bus });
  return { portal, bus, calls };
}

test('shortcutsAreBoundAtOnceAndTheirPressesArrive', async () => {
  const d = desktop({ GlobalShortcuts: 1, CreateSession: () => [0, { session_handle: '/s/1' }], BindShortcuts: (a) => [0, { shortcuts: a[1].map(([id]) => [id, { trigger_description: 'Super+X' }]) }] });
  assert.deepEqual(await d.portal.look(), { shortcuts: true, typing: false });
  const pressed = [];
  assert.deepEqual(await d.portal.shortcuts([{ id: 'dictate', description: 'Start', accelerator: 'Super+Shift+D' }], (id) => pressed.push(id)), { dictate: 'Super+X' });
  d.bus.emit('signal', { member: 'Activated', args: ['/s/other', 'dictate'] });
  d.bus.emit('signal', { member: 'Activated', args: ['/s/1', 'dictate', 5, {}] });
  assert.deepEqual(pressed, ['dictate']);
});

test('typingKeepsTheYesForTheNextTime', async () => {
  const d = desktop({ RemoteDesktop: 1, CreateSession: () => [0, { session_handle: '/s/2' }], Start: () => [0, { devices: 1, restore_token: 'next' }] });
  const t = await d.portal.typing('before');
  assert.equal(t.token, 'next');
  await t.press(KEY.shift, KEY.insert);
  await t.close();
  const select = d.calls.find(([m]) => m === 'SelectDevices')[1][1];
  assert.equal(select.restore_token.value, 'before');
  assert.equal(select.persist_mode.value, 2);
  assert.deepEqual(d.calls.filter(([m]) => m === 'NotifyKeyboardKeysym').map(([, a]) => [a[2], a[3]]), [[KEY.shift, 1], [KEY.insert, 1], [KEY.insert, 0], [KEY.shift, 0]]);
  assert.equal(d.calls.pop()[0], 'Close');
});

test('aNoIsSaidAsANo', async () => {
  const d = desktop({ RemoteDesktop: 1, CreateSession: () => [0, { session_handle: '/s/2' }], Start: () => [1, {}] });
  await assert.rejects(d.portal.typing(), (e) => e.refused && /you said no/.test(e.message));
});

test('withoutPortalsNothingIsPromised', async () => {
  const p = new Portal({ appId: 'app.test', open: async () => { throw new Error('no bus') } });
  assert.deepEqual(await p.look(), { shortcuts: false, typing: false });
});
