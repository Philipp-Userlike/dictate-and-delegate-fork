'use strict';
// The few Windows calls Electron doesn't offer, through koffi (as macos-native.js on the Mac): key
// presses (SendInput), the window in front and whether it runs as administrator, and the whole
// clipboard saved and put back, with every format on it. No admin rights are needed for any of it.

let native;

function load() {
  if (native !== undefined) return native;
  native = null;
  if (process.platform !== 'win32') return native;
  try {
    native = bind(require('koffi'));
  } catch (e) {
    module.exports.loadError = String((e && e.message) || e);
  }
  return native;
}

const VK = { SHIFT: 0x10, CONTROL: 0x11, ALT: 0x12, LWIN: 0x5b, RWIN: 0x5c, INSERT: 0x2d, V: 0x56, RETURN: 0x0d };
/** Not plain memory (drawing handles): Windows makes these again from the ones that are. */
const HANDLES = new Set([2 /* BITMAP */, 3 /* METAFILEPICT */, 9 /* PALETTE */, 14 /* ENHMETAFILE */, 0x80, 0x81, 0x82, 0x83, 0x8e]);
/** Said to the clipboard history and to other clipboard programs: this isn't something you copied. */
const PRIVATE_FORMATS = ['ExcludeClipboardContentFromMonitorProcessing', 'CanIncludeInClipboardHistory', 'CanUploadToCloudClipboard'];
/** OLE's own notes about the program the copy came from: wrong once that copy is replaced. */
const OLE_FORMATS = ['DataObject', 'Ole Private Data'];
const CF_UNICODETEXT = 13;

function bind(koffi) {
  const U = koffi.load('user32.dll'), K = koffi.load('kernel32.dll'), A = koffi.load('advapi32.dll');
  const f = {
    sendInput: U.func('uint32_t __stdcall SendInput(uint32_t n, void *inputs, int size)'),
    keyState: U.func('int16_t __stdcall GetAsyncKeyState(int vk)'),
    foreground: U.func('intptr_t __stdcall GetForegroundWindow()'),
    windowPid: U.func('uint32_t __stdcall GetWindowThreadProcessId(intptr_t hwnd, _Out_ uint32_t *pid)'),
    sendTimeout: U.func('intptr_t __stdcall SendMessageTimeoutW(intptr_t hwnd, uint32_t msg, uintptr_t w, intptr_t l, uint32_t flags, uint32_t ms, void *result)'),
    isWindow: U.func('bool __stdcall IsWindow(intptr_t hwnd)'),
    className: U.func('int __stdcall GetClassNameW(intptr_t hwnd, void *name, int max)'),
    createWindow: U.func('intptr_t __stdcall CreateWindowExW(uint32_t ex, str16 cls, str16 name, uint32_t style, int x, int y, int w, int h, intptr_t parent, intptr_t menu, intptr_t inst, void *param)'),
    openClipboard: U.func('bool __stdcall OpenClipboard(intptr_t hwnd)'),
    closeClipboard: U.func('bool __stdcall CloseClipboard()'),
    emptyClipboard: U.func('bool __stdcall EmptyClipboard()'),
    enumFormats: U.func('uint32_t __stdcall EnumClipboardFormats(uint32_t format)'),
    getData: U.func('intptr_t __stdcall GetClipboardData(uint32_t format)'),
    setData: U.func('intptr_t __stdcall SetClipboardData(uint32_t format, intptr_t mem)'),
    registerFormat: U.func('uint32_t __stdcall RegisterClipboardFormatW(str16 name)'),
    sequence: U.func('uint32_t __stdcall GetClipboardSequenceNumber()'),
    alloc: K.func('intptr_t __stdcall GlobalAlloc(uint32_t flags, size_t bytes)'),
    free: K.func('intptr_t __stdcall GlobalFree(intptr_t mem)'),
    lock: K.func('void * __stdcall GlobalLock(intptr_t mem)'),
    unlock: K.func('bool __stdcall GlobalUnlock(intptr_t mem)'),
    size: K.func('size_t __stdcall GlobalSize(intptr_t mem)'),
    copyIn: K.func('void __stdcall RtlMoveMemory(void *to, void *from, size_t bytes)'),
    openProcess: K.func('intptr_t __stdcall OpenProcess(uint32_t access, bool inherit, uint32_t pid)'),
    currentProcess: K.func('intptr_t __stdcall GetCurrentProcess()'),
    closeHandle: K.func('bool __stdcall CloseHandle(intptr_t h)'),
    imageName: K.func('bool __stdcall QueryFullProcessImageNameW(intptr_t h, uint32_t flags, void *name, _Inout_ uint32_t *size)'),
    openToken: A.func('bool __stdcall OpenProcessToken(intptr_t h, uint32_t access, _Out_ intptr_t *token)'),
    tokenInfo: A.func('bool __stdcall GetTokenInformation(intptr_t token, int cls, void *out, uint32_t size, _Out_ uint32_t *needed)'),
    subCount: A.func('void * __stdcall GetSidSubAuthorityCount(void *sid)'),
    subAuthority: A.func('void * __stdcall GetSidSubAuthority(void *sid, uint32_t n)'),
  };

  // INPUT for a key: type 1, then KEYBDINPUT at 8 (its union is aligned to 8, 40 bytes in all).
  const INPUT = 40;
  function send(keys) {
    const b = Buffer.alloc(INPUT * keys.length);
    keys.forEach(({ vk = 0, scan = 0, up = false, unicode = false, extended = false }, i) => {
      const o = i * INPUT;
      b.writeUInt32LE(1, o);
      b.writeUInt16LE(vk, o + 8);
      b.writeUInt16LE(scan, o + 10);
      b.writeUInt32LE((up ? 2 : 0) | (unicode ? 4 : 0) | (extended ? 1 : 0), o + 12);
    });
    return f.sendInput(keys.length, b, INPUT) === keys.length;
  }

  const held = () => [VK.SHIFT, VK.CONTROL, VK.ALT, VK.LWIN, VK.RWIN].filter((vk) => f.keyState(vk) & 0x8000);

  /** 0x2000 = as you started it, 0x3000 = as administrator; null when Windows doesn't say. */
  function integrity(process) {
    const token = [0], needed = [0];
    if (!f.openToken(process, 8 /* TOKEN_QUERY */, token)) return null;
    try {
      const b = Buffer.alloc(256);
      if (!f.tokenInfo(token[0], 25 /* TokenIntegrityLevel */, b, b.length, needed)) return null;
      const sid = koffi.decode(b, 'void *');
      const n = koffi.decode(f.subCount(sid), 'uint8_t');
      return koffi.decode(f.subAuthority(sid, n - 1), 'uint32_t');
    } finally {
      f.closeHandle(token[0]);
    }
  }

  let owner = 0;
  /** Opens the clipboard, runs fn, closes it. Another program may have it open for a moment. */
  function withClipboard(fn) {
    // An owner window is needed to put something on it. A message-only one: nobody sees it.
    if (!owner) owner = f.createWindow(0, 'STATIC', 'Dictate & Delegate clipboard', 0, 0, 0, 0, 0, -3, 0, 0, null);
    for (let i = 0; ; i++) {
      if (f.openClipboard(owner)) break;
      if (i === 20) throw new Error('another program holds the clipboard');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
    try {
      return fn();
    } finally {
      f.closeClipboard();
    }
  }

  function put(format, bytes) {
    const mem = f.alloc(2 /* MOVEABLE */, Math.max(1, bytes.length));
    if (!mem) throw new Error('no memory for the clipboard');
    const at = f.lock(mem);
    if (bytes.length) f.copyIn(at, bytes, bytes.length);
    f.unlock(mem);
    if (!f.setData(format, mem)) {
      f.free(mem);
      return false;
    }
    return true;
  }

  const hide = () => PRIVATE_FORMATS.map((n) => f.registerFormat(n)).forEach((id) => put(id, Buffer.alloc(4)));

  return {
    VK,
    held,
    /** Keys down in this order, up in the other. */
    press(...keys) {
      const down = keys.map((k) => (k === VK.INSERT ? { vk: k, extended: true } : { vk: k }));
      return send([...down, ...down.slice().reverse().map((k) => ({ ...k, up: true }))]);
    },
    release: (keys) => send(keys.map((vk) => ({ vk, up: true }))),
    type(text) {
      const units = [];
      for (let i = 0; i < text.length; i++) units.push({ scan: text.charCodeAt(i), unicode: true }, { scan: text.charCodeAt(i), unicode: true, up: true });
      for (let i = 0; i < units.length; i += 200) if (!send(units.slice(i, i + 200))) return false;
      return true;
    },

    /** The window in front: { pid, cls, exe, elevated }. elevated: it runs as administrator and this app doesn't, so Windows drops its key presses. */
    front() {
      const hwnd = f.foreground();
      if (!hwnd) return { hwnd: 0, pid: 0, cls: '', exe: '', elevated: false };
      const pid = [0];
      f.windowPid(hwnd, pid);
      const b = Buffer.alloc(512);
      const n = f.className(hwnd, b, 256);
      const cls = b.toString('utf16le', 0, n * 2);
      let exe = '', elevated = false;
      const h = f.openProcess(0x1000 /* QUERY_LIMITED_INFORMATION */, false, pid[0]);
      if (h) {
        const name = Buffer.alloc(2048), size = [1024];
        if (f.imageName(h, 0, name, size)) exe = name.toString('utf16le', 0, size[0] * 2).split('\\').pop();
        const theirs = integrity(h), ours = integrity(f.currentProcess());
        elevated = ours !== null && (theirs === null ? ours < 0x3000 : theirs > ours);
        f.closeHandle(h);
      }
      return { hwnd, pid: pid[0], cls, exe, elevated };
    },
    mine() {
      const pid = [0];
      f.windowPid(f.foreground(), pid);
      return pid[0] === process.pid;
    },

    /** Does the program behind this window take messages? One that hangs reads its keys and the clipboard later. */
    answers: (hwnd) => !f.isWindow(hwnd) || !!f.sendTimeout(hwnd, 0 /* WM_NULL */, 0, 0, 2 /* ABORTIFHUNG */, 250, null),
    clipboard: {
      sequence: () => f.sequence(),
      /** Everything on it: { formats: [{ format, data }], left: how many couldn't be copied }. */
      save: () =>
        withClipboard(() => {
          const formats = [];
          const ole = OLE_FORMATS.map((n) => f.registerFormat(n));
          let left = 0;
          for (let format = f.enumFormats(0); format; format = f.enumFormats(format)) {
            if (HANDLES.has(format) || ole.includes(format) || (format >= 0x300 && format < 0x400)) continue;
            const mem = f.getData(format);
            const n = mem ? Number(f.size(mem)) : 0;
            const at = mem ? f.lock(mem) : null;
            if (!at) {
              left++;
              continue;
            }
            try {
              formats.push({ format, data: Buffer.from(koffi.decode(at, koffi.array('uint8_t', n, 'Typed'))) });
            } finally {
              f.unlock(mem);
            }
          }
          return { formats, left };
        }),
      /** Text that is only there for the paste. */
      text: (text) =>
        withClipboard(() => {
          f.emptyClipboard();
          if (!put(CF_UNICODETEXT, Buffer.from(text + '\0', 'utf16le'))) throw new Error("Windows didn't take the text onto the clipboard");
          hide();
        }),
      restore: ({ formats }) =>
        withClipboard(() => {
          f.emptyClipboard();
          let failed = 0;
          for (const { format, data } of formats) if (!put(format, data)) failed++;
          // It's in the clipboard history already.
          if (formats.length) hide();
          return failed;
        }),
    },
  };
}

module.exports = { load, loadError: null, VK };
