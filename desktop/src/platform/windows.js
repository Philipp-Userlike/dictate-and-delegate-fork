'use strict';
// Windows 10 and 11.

const { app, shell, clipboard, globalShortcut, systemPreferences, Tray, Menu, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');
const native = require('./windows-native');
const uia = require('./windows-uia');
const { SealedVault } = require('./sealed-vault');
const updating = require('./updating');
const { problemOf, wordsOf } = require('./accelerator');
const { Shortcuts } = require('./shortcuts');
const { Lent } = require('./lent');
const { SerialQueue, sleep } = require('../core/util');

const { VK } = native;
/** How long the program in front gets to read the clipboard before it's put back. */
/** How long the shortcut's own keys, still held, are waited for before Ctrl+V. */
const HELD_MS = 1500;
/** Terminals that take Shift+Insert, not Ctrl+V (Windows Terminal and the console take Ctrl+V). */
const SHIFT_INSERT = new Set(['mintty', 'PuTTY', 'KiTTY']);

const PAGES = { microphone: 'ms-settings:privacy-microphone', systemSound: 'ms-settings:sound', notifications: 'ms-settings:notifications', autostart: 'ms-settings:startupapps', accessibility: 'ms-settings:' };
const YES = (how, why = '') => ({ ok: true, how, why, fix: null });

function create({ log, flavor }) {
  const name = flavor.name;
  const queue = new SerialQueue();
  /** The window the last text went into. */
  let into = 0;
  const lent = new Lent(
    {
      take(say) {
        const saved = native.load().clipboard.save();
        if (saved.left) say(`insert: ${saved.left} format(s) on the clipboard couldn't be saved`);
        return saved;
      },
      put(text) {
        const { clipboard: board } = native.load();
        board.text(text);
        return board.sequence();
      },
      busy: () => !native.load().answers(into),
      ours: (mark) => native.load().clipboard.sequence() === mark,
      back(saved, say) {
        const failed = native.load().clipboard.restore(saved);
        if (failed) say(`insert: ${failed} format(s) couldn't be put back on the clipboard`);
      },
    },
    { log },
  );
  app.on('before-quit', () => lent.back());
  const startArgs = ['--at-login'];
  /** Installed by its installer (then there's an uninstaller beside it), or the portable folder. */
  const installed = () => fs.existsSync(path.join(path.dirname(process.execPath), 'Uninstall.exe'));

  const shortcuts = new Shortcuts({
    globalShortcut,
    log,
    problem: (a) => problemOf(a, 'win32'),
    taken: (a) => `${wordsOf(a, 'win32')} couldn't be set: Windows or another program uses it. Choose another one.`,
    // Not Ctrl+Shift+Space as on the Mac: 1Password, Visual Studio Code, JetBrains and Word use it. Not
    // Ctrl+Alt: that is AltGr on many keyboards. Not Alt+Shift: that switches the keyboard's language.
    defaults: flavor.beta ? { dictate: '', call: '' } : { dictate: 'Super+Shift+D', call: 'Super+Control+Shift+D' },
  });

  const copied = async (text, why, say, log) => {
    lent.keep();
    await clipboard.writeText(text);
    log(`insert: copied instead (${why})`);
    return { how: 'copied', why, say };
  };

  async function keysUp(win) {
    for (const until = Date.now() + HELD_MS; win.held().length && Date.now() < until; ) await sleep(20);
    const still = win.held();
    if (still.length) win.release(still); // A stuck or long-held key would turn Ctrl+V into something else.
  }

  function insert(text, { method = 'paste', log: say = log } = {}) {
    return queue.run(async () => {
      const win = native.load();
      if (!win) return copied(text, 'unavailable', `Copied: the part that presses Ctrl+V couldn't be loaded (${native.loadError}).`, say);
      await keysUp(win);
      const front = win.front();
      const where = `${front.exe || 'unknown program'}, ${front.cls || 'no window'}`;
      // Windows drops the key presses silently there, so it has to be said.
      if (front.elevated) return copied(text, 'elevated', `Copied: ${front.exe.replace(/\.exe$/i, '') || 'the program in front'} runs as administrator, and Windows lets no normal program type into it. Paste with Ctrl+V.`, say);
      if (!front.hwnd) return copied(text, 'no-window', 'Copied: no window has the keyboard. Paste with Ctrl+V.', say);
      if (method === 'direct' && !/[\r\n\t]/.test(text)) {
        // Typed as characters, without the clipboard. A line break would be Enter, which sends in chats: those are pasted.
        if (win.type(text)) {
          say(`insert: typed ${text.length} characters (${where})`);
          return { how: 'inserted' };
        }
        say('insert: Windows refused the typed characters; pasting');
      }
      into = front.hwnd;
      await lent.lend(text, say);
      if (!(SHIFT_INSERT.has(front.cls) ? win.press(VK.SHIFT, VK.INSERT) : win.press(VK.CONTROL, VK.V))) {
        lent.keep();
        return { how: 'copied', why: 'blocked', say: 'Copied: Windows blocked the key press. Paste with Ctrl+V.' };
      }
      lent.pressed();
      say(`insert: pressed ${SHIFT_INSERT.has(front.cls) ? 'Shift+Insert' : 'Ctrl+V'} (${where})`);
      return { how: 'pasted' };
    });
  }

  const loginItem = () => ({ path: process.execPath, args: startArgs, name: app.name });

  return {
    computer: 'this computer',
    system: windowsName(process.getSystemVersion()),
    shortcuts,
    insert,
    async replace(old, text, opts = {}) {
      const win = native.load();
      if (!win || !old || win.front().elevated) return null;
      const say = opts.log || log;
      await queue.run(() => keysUp(win));
      return (await uia.select(old, say)) ? insert(text, { ...opts, method: 'paste' }) : null;
    },
    copy: (text) => (lent.keep(), clipboard.writeText(text)),

    caps() {
      const win = native.load();
      const types = win
        ? YES('Ctrl+V, and what was on the clipboard is put back', 'Not in programs that run as administrator: Windows lets no normal program type there, so the text is copied.')
        : { ok: false, how: 'copy', why: `Text is copied instead of inserted: the part that presses Ctrl+V couldn't be loaded (${native.loadError}).`, fix: null };
      return {
        shortcut: YES('Windows'),
        insert: types,
        replace: win ? YES('UI Automation', "In programs that don't say what is in their text field, the refined text goes to the cursor.") : types,
        systemSound: YES('what Windows plays'),
        keys: YES('encrypted by Windows for your user'),
        update: YES(installed() ? 'the installer, when you click Update' : 'its folder is replaced, when you click Update'),
        autostart: YES('Startup apps'),
        floatingWindow: YES('on top, never takes the keyboard', 'Programs in exclusive full screen (some games) cover it.'),
        tray: YES('beside the clock', 'Windows may put it behind the arrow ⌃ beside the clock; drag it out to keep it in view.'),
      };
    },

    focus: {
      mine: () => {
        const win = native.load();
        return win ? win.mine() : false;
      },
      /** Minimized windows hand the keyboard to the program that had it before. */
      async giveBack(hide) {
        const win = native.load();
        if (!win) return 'unavailable';
        if (!win.mine()) return 'not-active';
        const { BrowserWindow } = require('electron');
        if (hide) hide();
        else for (const w of BrowserWindow.getAllWindows()) if (w.isFocused()) w.minimize();
        for (let waited = 0; win.mine() && waited < 1000; waited += 25) await sleep(25);
        await sleep(120); // The program in front puts the cursor back in its field.
        return win.mine() ? 'still-active' : 'hidden';
      },
    },
    floating: {
      options: { type: 'toolbar', focusable: false, skipTaskbar: true },
      prepare(win) {
        win.setAlwaysOnTop(true, 'pop-up-menu');
        return 'no activation (WS_EX_NOACTIVATE), on top';
      },
    },

    permissions: () => ({ microphone: systemPreferences.getMediaAccessStatus('microphone'), accessibility: 'granted', systemSound: 'granted' }),
    // Windows has no question for desktop programs, only its switch.
    askMicrophone: async () => systemPreferences.getMediaAccessStatus('microphone') !== 'denied',
    askInsert: () => true,
    async openSettings(kind) {
      await shell.openExternal(PAGES[kind] || 'ms-settings:');
      return { ok: true };
    },

    systemSound: () => ({ ok: true, by: 'display', video: 'screen', name: "the computer's sound" }),
    vault: (dir, opts = {}) => new SealedVault(dir, { safe: require('electron').safeStorage, protection: () => 'Windows', ...opts }),

    updating: () => updating.windows({ installed: installed(), program: process.execPath, folder: path.dirname(process.execPath) }),
    autostart: {
      get: () => app.getLoginItemSettings(loginItem()).executableWillLaunchAtLogin,
      set(on) {
        app.setLoginItemSettings({ ...loginItem(), openAtLogin: !!on, enabled: !!on });
        const now = app.getLoginItemSettings(loginItem());
        if (now.executableWillLaunchAtLogin === !!on) return { ok: true };
        return { ok: false, error: on ? 'Windows has it switched off: Settings → Apps → Startup.' : "Windows didn't change it: Settings → Apps → Startup." };
      },
      started: () => process.argv.includes(startArgs[0]),
    },
    tray({ icon, tip = name, menu, onClick }) {
      const tray = new Tray(nativeImage.createFromPath(icon));
      tray.setToolTip(tip);
      if (menu) tray.setContextMenu(Menu.buildFromTemplate(menu));
      if (onClick) tray.on('click', onClick);
      return { ok: true, why: '', tray };
    },
    closing: () => `${name} goes on without its window: the shortcut works, and its icon beside the clock opens it again (maybe behind the arrow ⌃). Quit is in the icon's menu.`,
  };
}

/** "10.0.26100" → "Windows 11 (10.0.26100)". */
function windowsName(version) {
  const build = Number(String(version).split('.')[2]) || 0;
  return `Windows ${build >= 22000 ? 11 : 10} (${version})`;
}

module.exports = { create, windowsName, SHIFT_INSERT };
