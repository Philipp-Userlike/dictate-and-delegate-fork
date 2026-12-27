'use strict';
// src/platform on a real system, by itself: shortcut, insert into other programs with the clipboard
// put back, the small window that never takes the keyboard, keys, autostart, tray, the computer's
// sound. For test machines and containers: it types, clicks and shows windows.
//
//   npx electron test/layer            one JSON line per check in $DD_REPORT, pictures beside it
//   DD_ONLY=insert,sound               only these; DD_TIMES=5: the browsers as often
//
// Exit code 1: something that should work here didn't.

const { app, BrowserWindow, clipboard, ClipboardItem } = require('electron');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const WIN = process.platform === 'win32', MAC = process.platform === 'darwin', LINUX = process.platform === 'linux';
const REPORT = path.resolve(process.env.DD_REPORT || 'layer-report.jsonl');
const ONLY = (process.env.DD_ONLY || '').split(',').filter(Boolean);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-layer-'));
app.setPath('userData', path.join(tmp, 'data'));
app.on('window-all-closed', () => {});
fs.mkdirSync(path.dirname(REPORT), { recursive: true });
fs.writeFileSync(REPORT, '');

let bad = 0;
const say = (o) => {
  const line = JSON.stringify(o);
  fs.appendFileSync(REPORT, line + '\n');
  process.stdout.write(line + '\n');
};
const log = (l) => say({ log: l });
async function check(name, fn) {
  if (ONLY.length && !ONLY.some((o) => name.startsWith(o))) return;
  const since = Date.now();
  try {
    const v = await Promise.race([fn(), sleep(60_000).then(() => Promise.reject(new Error('no end after 60 s')))]);
    if (v && v.ok === false) bad++;
    say({ check: name, ok: true, ms: Date.now() - since, ...(v || {}) });
  } catch (e) {
    bad++;
    if (/^(insert|small|give)/.test(name)) await picture('failed-' + name.replace(/\W+/g, '-').toLowerCase());
    say({ check: name, ok: false, ms: Date.now() - since, error: String((e && e.stack) || e).split('\n').slice(0, 4).join(' | ') });
  }
}
async function until(fn, ms, what) {
  for (const end = Date.now() + ms; ; await sleep(100)) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('waited for ' + what);
  }
}
const equal = (a, b, what) => {
  if (a !== b) throw new Error(`${what}: ${JSON.stringify(a)} instead of ${JSON.stringify(b)}`);
};

/** A picture of the whole screen, for looking at. */
async function picture(name) {
  const file = path.join(path.dirname(REPORT), name + '.png');
  try {
    if (MAC) execFileSync('screencapture', ['-x', file]);
    else {
      const { desktopCapturer, screen } = require('electron');
      const { width, height } = screen.getPrimaryDisplay().size;
      const [s] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height } });
      fs.writeFileSync(file, s.thumbnail.toPNG());
    }
  } catch (e) {
    log(`no picture ${name}: ${e.message}`);
  }
}

// ------------------------------------------------------------------ a browser's text field

/** A page with one text field that tells what is in it. */
let field = '', kind = '';
const server = http.createServer((q, r) => {
  if (q.method === 'POST') {
    let b = '';
    q.on('data', (d) => (b += d)).on('end', () => ((field = b), r.end()));
    return;
  }
  r.setHeader('content-type', 'text/html');
  const box = kind === 'rich' ? '<div id=t contenteditable style="border:1px solid;min-height:8em"></div>' : '<textarea id=t rows=12 cols=70 autofocus></textarea>';
  r.end(`<!doctype html><title>dd-field</title>${box}<script>const t=document.getElementById('t');t.focus();onfocus=()=>t.focus();const s=()=>fetch('/',{method:'POST',body:'ready:'+(t.value??t.innerText)});t.oninput=s;const w=()=>document.hasFocus()?s():setTimeout(w,100);w()</script>`);
});

const started = [];
function run(cmd, args = [], options = {}) {
  const p = spawn(cmd, args, { stdio: 'ignore', ...options });
  p.on('error', (e) => log(`${cmd}: ${e.message}`));
  started.push(p);
  return p;
}
const end = (p) => {
  try {
    if (WIN) execFileSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore' });
    else p.kill('SIGKILL');
  } catch {}
};

/** Browsers there are on this machine, as [name, start(url)]. */
function browsers() {
  // A new one each time: the one before may still be closing.
  const profile = (n) => {
    const dir = fs.mkdtempSync(path.join(tmp, n + '-'));
    if (n === 'ff') fs.writeFileSync(path.join(dir, 'user.js'), ['browser.preonboarding.enabled', 'browser.aboutwelcome.enabled', 'datareporting.policy.dataSubmissionEnabled', 'browser.sessionstore.resume_from_crash'].map((k) => `user_pref("${k}", false);`).join('\n') + '\nuser_pref("termsofuse.bypassNotification", true);');
    return dir;
  };
  const chrome = (n) => ['--user-data-dir=' + profile(n), '--no-first-run', '--no-default-browser-check', '--disable-sync', '--window-size=900,600', '--window-position=40,40', ...(LINUX ? ['--no-sandbox', '--password-store=basic'] : []), '--app='];
  const at = [];
  const add = (n, file, args) => fs.existsSync(file) && !at.some(([had]) => had === n) && at.push([n, (url) => run(file, args(url))]);
  const chromium = (n) => (url) => [...chrome(n).slice(0, -1), '--app=' + url];
  if (WIN) {
    add('Edge', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', chromium('edge'));
    add('Firefox', 'C:\\Program Files\\Mozilla Firefox\\firefox.exe', (url) => ['-no-remote', '-profile', profile('ff'), url]);
  }
  if (MAC) add('Chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', chromium('chrome'));
  if (LINUX) {
    for (const f of ['/usr/bin/chromium', '/usr/bin/google-chrome']) add('Chromium', f, chromium('chrome'));
    for (const f of ['/usr/bin/firefox', '/usr/bin/firefox-esr']) add('Firefox', f, (url) => ['-no-remote', '-profile', profile('ff'), url]);
  }
  return at;
}

app.whenReady().then(async () => {
  const platform = require('../../src/platform').create({ log, flavor: { name: 'DD Layer Test', beta: false, scheme: 'dd-layer-test', hotkey: 'Control+Shift+Space', callHotkey: 'Control+Alt+Shift+Space' } });
  say({ system: platform.system, arch: process.arch, electron: process.versions.electron, chrome: process.versions.chrome });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const plain = (v) => JSON.parse(JSON.stringify(v));

  await check('caps', async () => ({ caps: Object.fromEntries(Object.entries(plain(platform.caps())).map(([k, v]) => [k, `${v.ok ? 'yes' : 'NO'}: ${v.how}${v.why ? ' — ' + v.why : ''}`])), permissions: platform.permissions() }));

  // ---------------------------------------------------------------- the shortcut
  /** Presses it as a person does, from outside the app. */
  async function press(accelerator) {
    const parts = accelerator.split('+').map((p) => p.toLowerCase());
    if (WIN) {
      const native = require('../../src/platform/windows-native').load();
      const vk = { super: 0x5b, shift: 0x10, control: 0x11, alt: 0x12 };
      return native.press(...parts.map((p) => vk[p] || p.toUpperCase().charCodeAt(0)));
    }
    if (LINUX) {
      const { X11 } = require('../../src/platform/x11');
      const x = await X11.open(), keys = await x.keys();
      const sym = { super: 0xffeb, shift: 0xffe1, control: 0xffe3, alt: 0xffe9 };
      const codes = parts.map((p) => keys.codes.get(sym[p] || p.charCodeAt(0)));
      await x.press([...codes.map((c) => [c, true]), ...codes.reverse().map((c) => [c, false])]);
      return x.close();
    }
    const flags = { command: 'command down', shift: 'shift down', control: 'control down', alt: 'option down' };
    execFileSync('osascript', ['-e', `tell application "System Events" to key code 49 using {${parts.slice(0, -1).map((p) => flags[p]).join(', ')}}`]);
  }
  await check('shortcut', async () => {
    const said = {};
    for (const [name, accelerator] of Object.entries(platform.shortcuts.defaults)) {
      let n = 0;
      const r = platform.shortcuts.register(name, accelerator, () => n++);
      if (!r.ok) throw new Error(r.error);
      await sleep(200);
      await press(accelerator);
      await until(() => n, 5000, `${platform.shortcuts.readable(accelerator)} to arrive`);
      platform.shortcuts.suspend(true);
      await press(accelerator);
      await sleep(400);
      equal(n, 1, 'presses while suspended and before');
      equal(platform.shortcuts.suspend(false).length, 0, 'not back');
      said[name] = platform.shortcuts.readable(accelerator);
    }
    platform.shortcuts.unregisterAll();
    if (WIN) {
      const taken = platform.shortcuts.register('x', 'Super+L', () => {});
      equal(taken.ok, false, 'Win+L, which Windows keeps for itself');
      said.taken = taken.error;
    }
    return said;
  });

  // ---------------------------------------------------------------- inserting
  const TEXT = 'Grüße, “quotes” & 日本語 🙂\nsecond line';
  /** Several kinds of things copied at once, as from a web page. */
  const before = async () => {
    const png = require('electron').nativeImage.createFromBitmap(Buffer.alloc(16 * 16 * 4, 200), { width: 16, height: 16 }).toPNG();
    await clipboard.write([new ClipboardItem({ 'text/plain': 'what was copied before', 'text/html': '<b>what was</b> copied before', 'image/png': new Blob([png], { type: 'image/png' }) })]);
    return clipboardNow();
  };
  const clipboardNow = async () => {
    const out = {};
    for (const item of await clipboard.read()) for (const t of item.types) if (/^(text|image)\//.test(t)) out[t] = (await (await item.getType(t)).arrayBuffer()).byteLength;
    out.text = await clipboard.readText();
    return JSON.stringify(out);
  };
  async function into(name, { ready, value, replace = null }) {
    await ready();
    await sleep(1200); // The window comes to the front.
    const had = await before();
    const since = Date.now();
    const r = await platform.insert(TEXT, { log });
    if (r.how === 'copied') throw new Error(`${r.how}: ${r.why}: ${r.say}`);
    await until(async () => (await value()) === TEXT, 12_000, `the text in ${name}`).catch(async (e) => {
      throw new Error(`${e.message}; there is ${JSON.stringify(await value())}`);
    });
    const took = Date.now() - since;
    await until(async () => (await clipboardNow()) === had, 7000, 'the clipboard to be as before, there is ' + (await clipboardNow()));
    const out = { how: r.how, took };
    if (replace !== null) {
      const again = await platform.replace(TEXT, 'refined\ntext', { log });
      out.replace = again ? again.how : 'not found: inserted at the cursor instead';
      if (again) await until(async () => (await value()) === 'refined\ntext', 4000, `the refined text in ${name}; there is ${JSON.stringify(await value())}`);
      else if (replace) throw new Error('replace: not found');
    }
    await picture('insert-' + name.replace(/\W+/g, '-').toLowerCase());
    return out;
  }
  for (const [name, start] of Array(Number(process.env.DD_TIMES) || 1).fill(browsers()).flat())
    for (kind of ['plain', 'rich'])
      await check(`insert ${name} ${kind}`, async () => {
        field = '';
        const p = start(url);
        try {
          return await into(`${name} ${kind}`, { ready: () => until(() => field.startsWith('ready:'), 30_000, name), value: () => field.replace(/^ready:/, '').replace(/\n$/, ''), replace: WIN || MAC ? false : null });
        } finally {
          end(p);
          await sleep(700);
        }
      });
  if (WIN)
    await check('insert Notepad', async () => {
      const uia = require('../../src/platform/windows-uia');
      const native = require('../../src/platform/windows-native').load();
      run('notepad.exe');
      let shown = '';
      return into('Notepad', {
        ready: () => until(() => /notepad/i.test(native.front().exe), 20_000, 'Notepad in front, there is ' + native.front().exe),
        // It tells what is in it only by being asked to select it.
        value: async () => ((shown = [TEXT, 'refined\ntext'].find((t) => t !== shown) && (await uia.select(TEXT, log)) ? TEXT : (await uia.select('refined\ntext', log)) ? 'refined\ntext' : '?'), await sleep(50), native.press(0x23), shown),
        replace: true,
      }).finally(() => {
        try {
          execFileSync('taskkill', ['/IM', 'notepad.exe', '/F'], { stdio: 'ignore' });
        } catch {}
      });
    });
  if (WIN)
    await check('insert console', async () => {
      const file = path.join(tmp, 'typed.txt'), native = require('../../src/platform/windows-native').load();
      const bat = path.join(tmp, 'ask.cmd');
      fs.writeFileSync(bat, `@echo off\r\nset /p x=\r\nsetlocal enabledelayedexpansion\r\n>"${file}" echo !x!\r\npause\r\n`);
      run('cmd.exe', ['/c', 'start', 'conhost.exe', 'cmd.exe', '/k', bat]);
      await until(() => native.front().cls === 'ConsoleWindowClass', 15_000, 'the console in front, there is ' + native.front().cls);
      await sleep(1500);
      const r = await platform.insert('hello console', { log });
      native.press(0x0d);
      await until(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8').trim() === 'hello console', 5000, 'the text in the console');
      try {
        execFileSync('taskkill', ['/IM', 'conhost.exe', '/F'], { stdio: 'ignore' });
      } catch {}
      return r;
    });
  if (LINUX)
    for (const [name, start] of Object.entries({
      xterm: (f) => run('xterm', ['-e', 'sh', '-c', `cat > '${f}'`]),
      'gnome-terminal': (f) => run('gnome-terminal', ['--wait', '--', 'sh', '-c', `cat > '${f}'`]),
      konsole: (f) => run('konsole', ['-e', 'sh', '-c', `cat > '${f}'`]),
    })) {
      if (!process.env.PATH.split(':').some((d) => fs.existsSync(path.join(d, name)))) continue;
      await check('insert ' + name, async () => {
        const file = path.join(tmp, name), x = await require('../../src/platform/x11').X11.open();
        const p = start(file);
        await until(() => fs.existsSync(file), 20_000, name);
        await sleep(1500);
        const had = await before();
        const r = await platform.insert('hello terminal\n', { log });
        await until(() => fs.readFileSync(file, 'utf8') === 'hello terminal\n', 5000, `the text in ${name}, there is ${fs.readFileSync(file, 'utf8')}`);
        await until(async () => (await clipboardNow()) === had, 7000, 'the clipboard to be as before');
        x.close();
        end(p);
        await sleep(500);
        return r;
      });
    }
  if (MAC)
    await check('insert TextEdit', async () => {
      const file = path.join(tmp, 'note.txt');
      fs.writeFileSync(file, '');
      execFileSync('open', ['-a', 'TextEdit', file]);
      const read = () => execFileSync('osascript', ['-e', 'tell application "System Events" to get value of text area 1 of scroll area 1 of window 1 of process "TextEdit"']).toString().replace(/\n$/, '').replace(/\r/g, '\n');
      return into('TextEdit', { ready: () => sleep(4000), value: async () => read(), replace: true });
    });
  await check('insert with nothing in front', async () => {
    // Whatever there is then, the text isn't lost.
    for (const w of BrowserWindow.getAllWindows()) w.hide();
    const r = await platform.insert('kept', { log });
    if (r.how === 'copied') equal(await clipboard.readText(), 'kept', 'on the clipboard');
    return { ...r };
  });

  // ---------------------------------------------------------------- the small window
  await check('small window', async () => {
    kind = 'plain';
    const [name, start] = browsers()[0] || [];
    if (!name) return { skipped: 'no browser here' };
    field = '';
    const p = start(url);
    await until(() => field.startsWith('ready:'), 30_000, name);
    await sleep(1500);
    const front = async () =>
      WIN ? require('../../src/platform/windows-native').load().front().exe : LINUX ? (await frontX()).cls : require('../../src/platform/mac-native').load().frontApp();
    const frontX = async () => {
      const x = await require('../../src/platform/x11').X11.open();
      const f = await x.front();
      x.close();
      return f;
    };
    const had = await front();
    const win = new BrowserWindow({ width: 320, height: 90, x: 500, y: 300, frame: false, resizable: false, alwaysOnTop: true, show: false, ...platform.floating.options });
    const how = platform.floating.prepare(win);
    let clicks = 0;
    win.webContents.on('console-message', () => clicks++);
    await win.loadURL('data:text/html,<body style="margin:0;background:seagreen"><button style="width:320px;height:90px" onmousedown="console.log(1)">small window');
    win.showInactive();
    await sleep(1000);
    equal(await front(), had, 'in front once it is shown');
    // A click on it, from outside.
    if (WIN) {
      const koffi = require('koffi'), U = koffi.load('user32.dll');
      const { x, y } = require('electron').screen.dipToScreenPoint({ x: 600, y: 340 });
      U.func('bool __stdcall SetCursorPos(int x, int y)')(x, y);
      const mouse = U.func('void __stdcall mouse_event(uint32_t f, uint32_t x, uint32_t y, uint32_t d, uintptr_t e)');
      mouse(2, 0, 0, 0, 0);
      mouse(4, 0, 0, 0, 0);
    } else if (LINUX) execFileSync('xdotool', ['mousemove', '600', '340', 'click', '1']);
    else execFileSync('osascript', ['-e', 'tell application "System Events" to click at {600, 340}']);
    await until(() => clicks, 4000, 'the click on it');
    await sleep(400);
    equal(await front(), had, 'in front after a click on it');
    await picture('small-window');
    // And right then, inserting reaches the program behind.
    const r = await platform.insert('after a click', { log });
    await until(() => field === 'ready:after a click', 4000, `the text; there is ${JSON.stringify(field)}`);
    win.destroy();
    end(p);
    return { how, front: had, insert: r.how };
  });

  await check('give the focus back', async () => {
    kind = 'plain';
    const [name, start] = browsers()[0] || [];
    if (!name) return { skipped: 'no browser here' };
    field = '';
    const p = start(url);
    await until(() => field.startsWith('ready:'), 30_000, name);
    await sleep(1200);
    const win = new BrowserWindow({ width: 500, height: 300 });
    win.show();
    win.focus();
    app.focus({ steal: true });
    await until(() => platform.focus.mine(), 5000, 'this window to have the keyboard');
    const how = await platform.focus.giveBack(MAC ? () => app.hide() : undefined);
    const r = await platform.insert('back again', { log });
    await until(() => field === 'ready:back again', 4000, `the text; there is ${JSON.stringify(field)}`);
    win.destroy();
    end(p);
    return { how, insert: r.how };
  });

  // ---------------------------------------------------------------- keys, login, tray, settings
  await check('keys', async () => {
    const dir = path.join(tmp, 'vault'), v = platform.vault(dir, { log });
    await v.load();
    v.set('made-up', 'sk-1234');
    await v.flush();
    const w = platform.vault(dir, { log });
    await w.load();
    equal(w.get('made-up'), 'sk-1234', 'read back');
    return { how: w.how(), files: fs.readdirSync(dir), readable: fs.readdirSync(dir).some((f) => fs.readFileSync(path.join(dir, f), 'utf8').includes('sk-1234')) };
  });
  await check('autostart', async () => {
    const was = platform.autostart.get();
    const on = platform.autostart.set(true), after = platform.autostart.get();
    const off = platform.autostart.set(false), end = platform.autostart.get();
    if (on.ok) equal(after, true, 'after switching on');
    equal(end, false, 'after switching off');
    return { was, on, off };
  });
  await check('tray', async () => {
    const icon = path.join(tmp, 'icon.png');
    fs.writeFileSync(icon, require('electron').nativeImage.createFromBitmap(Buffer.alloc(16 * 16 * 4, 255), { width: 16, height: 16 }).toPNG());
    const t = platform.tray({ icon, tip: 'test', menu: [{ label: 'Quit' }], onClick: () => {} });
    await sleep(500);
    if (t.tray) t.tray.destroy();
    return { ok: t.ok, why: t.why };
  });
  await check('notification', async () => {
    const { Notification } = require('electron');
    const n = new Notification({ title: 'Layer test', body: 'hello' });
    const how = await new Promise((r) => {
      n.on('show', () => r('shown'));
      n.on('failed', (_e, why) => r('failed: ' + why));
      setTimeout(() => r('no answer'), 5000);
      n.show();
    });
    return { supported: Notification.isSupported(), how };
  });

  // ---------------------------------------------------------------- sound
  await check('sound', async () => {
    const { AudioBridge } = require('../../src/main/audio-bridge');
    const audio = new AudioBridge({ log, platform });
    const frames = [], warnings = [];
    const sink = { frame: (pcm, by) => frames.push({ at: performance.now(), n: pcm.length, by, loud: Math.max(...new Int16Array(pcm.buffer, pcm.byteOffset, 320)) }), failed: (w) => warnings.push('failed: ' + w), warning: (w) => warnings.push(w), computerStopped: (w) => warnings.push('stopped: ' + w) };
    let r, mic = true;
    try {
      r = await audio.listenStart({ mic: true }, sink);
    } catch (e) {
      // No microphone on this machine: the computer's sound alone.
      log('without a microphone: ' + e.message);
      mic = false;
      r = await audio.listenStart({ mic: false, computer: true }, sink);
    }
    await sleep(1000);
    const on = mic ? await audio.listenSwitch({ computer: true }) : r.computer;
    const from = frames.length;
    // A tone played by another program.
    const wav = path.join(tmp, 'tone.wav'), n = 48000 * 3, b = Buffer.alloc(44 + n * 2);
    b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(48000, 24); b.writeUInt32LE(96000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(9000 * Math.sin((2 * Math.PI * 440 * i) / 48000)), 44 + i * 2);
    fs.writeFileSync(wav, b);
    const p = WIN ? run('powershell', ['-NoProfile', '-c', `(New-Object Media.SoundPlayer '${wav}').PlaySync()`]) : MAC ? run('afplay', [wav]) : run('paplay', [wav]);
    await sleep(WIN ? 7500 : 4500); // PowerShell takes its time to start.
    end(p);
    const during = frames.slice(from);
    const off = mic ? await audio.listenSwitch({ computer: false }) : '';
    await sleep(500);
    audio.listenStop();
    const ms = frames.length > 1 ? frames[frames.length - 1].at - frames[0].at : 0;
    const v = { mic: mic ? r.label : 'none', computer: on || 'on', heard: `${during.filter((f) => f.by).length} of ${during.length} frames`, loudest: Math.max(0, ...during.map((f) => f.loud)), frames: frames.length, expected: Math.round(ms / 20) + 1, off, warnings };
    if (on || during.filter((f) => f.by).length < 75 || Math.abs(v.frames - v.expected) > 8) v.ok = false;
    audio.win.destroy();
    return v;
  });

  await picture('end');
  for (const p of started) end(p);
  server.close();
  say({ done: true, bad });
  app.exit(bad ? 1 : 0);
}).catch((e) => {
  say({ failed: String((e && e.stack) || e) });
  app.exit(1);
});
