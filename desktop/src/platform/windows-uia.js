'use strict';
// "Insert refined" on Windows: is what was inserted still there, unchanged, right before the
// cursor? UI Automation says so in Notepad, Word, browsers and most other apps, and can select it.
//
// Its calls go to the other program and wait for it, so they never run on the app's own thread:
// a program that hangs would hang this one, and the wait would run window messages in the middle
// of a JavaScript call. koffi's worker threads make them, all in one COM apartment.

const { withTimeout } = require('../core/util');

const MAX_MS = 3000;
const TEXT_PATTERN = 10014, CHARACTER = 0, START = 0, END = 1;

let bound;
function bind(koffi) {
  const ole = koffi.load('ole32.dll'), oleaut = koffi.load('oleaut32.dll');
  const plain = {
    mta: ole.func('int32_t __stdcall CoIncrementMTAUsage(_Out_ void **cookie)'),
    create: ole.func('int32_t __stdcall CoCreateInstance(void *cls, void *outer, uint32_t ctx, void *iid, _Out_ void **out)'),
    bstrLength: oleaut.func('uint32_t __stdcall SysStringLen(void *s)'),
    bstrFree: oleaut.func('void __stdcall SysFreeString(void *s)'),
  };
  const P = {
    release: koffi.proto('uint32_t __stdcall DDRelease(void *self)'),
    out: koffi.proto('int32_t __stdcall DDOut(void *self, _Out_ void **out)'),
    intOut: koffi.proto('int32_t __stdcall DDIntOut(void *self, int a, _Out_ void **out)'),
    outInt: koffi.proto('int32_t __stdcall DDOutInt(void *self, _Out_ int *out)'),
    move: koffi.proto('int32_t __stdcall DDMove(void *self, int endpoint, int unit, int count, _Out_ int *moved)'),
    none: koffi.proto('int32_t __stdcall DDNone(void *self)'),
  };
  const later = (fn, ...args) => new Promise((resolve, reject) => fn.async(...args, (e, r) => (e ? reject(e) : resolve(r))));
  /** The nth method of a COM object, called on a worker thread. */
  const call = (obj, n, proto, ...args) => {
    const table = koffi.decode(obj, 'void *');
    return later(koffi.decode(koffi.decode(table, n * 8, 'void *'), proto), obj, ...args);
  };
  const ok = (hr, what) => {
    if (hr < 0) throw new Error(`${what} 0x${(hr >>> 0).toString(16)}`);
  };
  return { koffi, plain, P, later, call, ok };
}

const guid = (s) => {
  const [a, b, c, d, e] = s.split('-');
  const out = Buffer.alloc(16);
  out.writeUInt32LE(parseInt(a, 16), 0);
  out.writeUInt16LE(parseInt(b, 16), 4);
  out.writeUInt16LE(parseInt(c, 16), 6);
  Buffer.from(d + e, 'hex').copy(out, 8);
  return out;
};
const UIA8 = guid('e22ad333-b25f-460c-83d0-0581107395c9');
const IID = guid('30cbe57d-d9d0-452a-ab13-7ac5ac4825ee');

let automation = null;

/** Newlines differ from program to program (\r, \r\n, \n), and web pages turn spaces into no-break ones. */
const same = (s) => String(s).replace(/\r\n?|\u2028|\u000b/g, '\n').replace(/\u00a0/g, ' ');

/**
 * Selects `old` where it stands right before the cursor (or is selected). true: it's selected now;
 * false: it isn't there, or this program doesn't say.
 */
async function select(old, log) {
  bound = bound || bind(require('koffi'));
  const { koffi, plain, P, later, call, ok } = bound;
  const mine = [];
  const own = (p) => (p && mine.push(p), p);
  const get = async (what, obj, n, proto, ...args) => {
    const out = [null];
    ok(await call(obj, n, proto, ...args, out), what);
    return out[0];
  };
  const text = async (range) => {
    const s = await get('GetText', range, 12, P.intOut, -1);
    if (!s) return '';
    const n = plain.bstrLength(s);
    const t = n ? Buffer.from(koffi.decode(s, koffi.array('uint8_t', n * 2, 'Typed'))).toString('utf16le') : '';
    plain.bstrFree(s);
    return same(t);
  };
  const move = async (range, endpoint, count) => {
    const moved = [0];
    ok(await call(range, 14, P.move, endpoint, CHARACTER, count, moved), 'MoveEndpointByUnit');
    return moved[0];
  };
  let done = false;
  const work = (async () => {
    if (!automation) {
      ok(plain.mta([null]), 'CoIncrementMTAUsage');
      const out = [null];
      ok(await later(plain.create, UIA8, null, 1, IID, out), 'CUIAutomation8');
      automation = out[0];
    }
    const field = own(await get('GetFocusedElement', automation, 8, P.out));
    if (!field) return false;
    const pattern = own(await get('TextPattern', field, 16, P.intOut, TEXT_PATTERN));
    if (!pattern) return log('replace: the field in front gives no text (no TextPattern)'), false;
    const selection = own(await get('GetSelection', pattern, 5, P.out));
    if (!selection) return false;
    const n = [0];
    ok(await call(selection, 3, P.outInt, n), 'selections');
    if (n[0] < 1) return false;
    const range = own(await get('GetElement', selection, 4, P.intOut, 0));
    const want = same(old);
    const now = await text(range);
    if (now !== want) {
      if (now) return false; // Something else is selected.
      // Back over it, one more for a space the program may have added; what is too much comes off again.
      await move(range, START, -(want.length + 1));
      let got = await text(range);
      if (got.endsWith(' ') && !want.endsWith(' ') && got.slice(0, -1).endsWith(want)) {
        await move(range, END, -1);
        got = got.slice(0, -1);
      }
      for (let i = 0; i < 200 && got !== want && got.length > want.length && got.endsWith(want); i++) {
        if (!(await move(range, START, 1))) break;
        got = await text(range);
      }
      if (got !== want) return false;
    }
    if (done) return false; // Too late: the caller has gone on.
    ok(await call(range, 16, P.none), 'Select');
    return true;
  })();
  // Released once it's through, also when it answers too late.
  work.catch(() => {}).then(() => mine.forEach((p) => call(p, 2, P.release).catch(() => {})));
  try {
    return await withTimeout(work, MAX_MS, 'the program in front gives no answer');
  } catch (e) {
    log(`replace: ${e.message}`);
    return false;
  } finally {
    done = true;
  }
}

module.exports = { select, same };
