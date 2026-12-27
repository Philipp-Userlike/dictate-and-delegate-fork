'use strict';
// The app's own window: your recordings, the one you opened, assistants and settings. It can be
// closed; the shortcut and the small window go on without it.

const path = require('path');
const { pathToFileURL } = require('url');
const { app, BrowserWindow, ipcMain, screen } = require('electron');
const { caller } = require('../core/window-log');

const RENDERER = path.join(__dirname, '..', 'renderer');
const PAGE = pathToFileURL(path.join(RENDERER, 'app.html')).href;
/** Where it was and how large, "windowBounds". */
const BOUNDS = 'windowBounds';

class MainWindow {
  /** openExternal(url); onChange(): it came, went or shows something else (the small window follows). */
  constructor({ ctx, hub, board, openExternal, onChange = () => {}, onClosed = () => {} }) {
    Object.assign(this, { ctx, hub, board, openExternal, onChange, onClosed, win: null, timer: null, ready: false });
    const mine = (fn) => (e, ...a) => (this.win && !this.win.isDestroyed() && e.sender === this.win.webContents ? fn(...a) : undefined);
    ipcMain.on('chat:show', mine((id) => {
      board.show(String(id || ''));
      board.fresh();
      this.soon();
      onChange();
    }));
    ipcMain.on('app:ready', mine(() => (this.ready = true)));
    ipcMain.on('chat:url', mine((url) => openExternal(url)));
    ipcMain.handle('chat:act', mine((name, arg, more) => hub.run(() => board.act(name, arg, more))));
    hub.on('change', () => this.soon());
    board.on('change', () => this.soon());
  }

  visible() {
    return !!this.win && !this.win.isDestroyed() && this.win.isVisible() && !this.win.isMinimized();
  }

  /** In front, with this chat in it. */
  shows(id) {
    return this.visible() && this.win.isFocused() && this.board.id === id;
  }

  send(channel, ...args) {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send(channel, ...args);
  }

  event(name, payload) {
    this.send('event', name, payload);
  }

  soon() {
    if (this.timer || !this.board.id) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.hub.run(() => this.draw());
    }, 40);
  }

  draw() {
    const { id } = this.board;
    if (!id || !this.win || this.win.isDestroyed()) return;
    this.send('chat', this.board.state({ visible: this.visible() && this.win.isFocused() }), id);
    clearTimeout(this.again);
    if (this.hub.now && this.hub.now.id === id && this.visible()) this.again = setTimeout(() => this.soon(), 200);
  }

  saved() {
    const b = this.ctx.prefs.get(BOUNDS, null);
    if (!b || !(b.width > 0)) return {};
    const area = screen.getDisplayMatching(b).workArea;
    // Only where enough of it can be seen.
    const seen = b.x < area.x + area.width - 80 && b.x + b.width > area.x + 80 && b.y >= area.y - 10 && b.y < area.y + area.height - 60;
    return { width: Math.min(b.width, area.width), height: Math.min(b.height, area.height), ...(seen ? { x: b.x, y: b.y } : {}) };
  }

  open(page = '') {
    const { ctx } = this;
    ctx.windowLog.log(`main window: open (${page || 'as it is'})`, caller(new Error().stack));
    if (this.win && !this.win.isDestroyed()) {
      if (page) this.send('navigate', page);
      if (this.win.isMinimized()) this.win.restore();
      this.win.show();
      this.win.focus();
      if (process.platform === 'darwin') app.focus({ steal: true });
      return this.win;
    }
    const mac = process.platform === 'darwin';
    const win = (this.win = new BrowserWindow({
      width: 1040,
      height: 740,
      ...this.saved(),
      minWidth: 760,
      minHeight: 480,
      title: ctx.flavor.name,
      titleBarStyle: mac ? 'hiddenInset' : 'default',
      autoHideMenuBar: true,
      show: false,
      ...(mac ? {} : { icon: path.join(RENDERER, 'icon.png') }),
      webPreferences: { preload: path.join(RENDERER, 'preload.js'), contextIsolation: true, sandbox: true, spellcheck: false },
    }));
    this.ready = false;
    this.board.show('');
    win.loadFile(path.join(RENDERER, 'app.html'), { query: { page: page || 'home', app: ctx.flavor.name } });
    win.once('ready-to-show', () => {
      win.show();
      if (mac) app.focus({ steal: true });
    });
    // Links open in the browser, never inside the app; a dropped file or a link mustn't replace the page.
    win.webContents.setWindowOpenHandler(({ url }) => {
      this.openExternal(url);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (e, url) => {
      if (url.split(/[?#]/)[0] === PAGE) return;
      e.preventDefault();
      if (!url.startsWith('file:')) this.openExternal(url);
    });
    win.webContents.on('did-start-navigation', (e) => e.isMainFrame && !e.isSameDocument && this.onClosed('reload'));
    win.webContents.on('render-process-gone', (_e, d) => {
      ctx.log(`main window: its page ended (${d.reason}); loading it again`);
      if (!win.isDestroyed()) win.webContents.reload();
    });
    for (const ev of ['show', 'hide', 'focus', 'blur', 'minimize', 'restore']) win.on(ev, () => {
      ctx.windowLog.log('main window: ' + ev);
      this.soon();
      this.onChange();
    });
    win.on('show', () => ctx.emit('looked'));
    let saving = null;
    const save = () => {
      clearTimeout(saving);
      saving = setTimeout(() => !win.isDestroyed() && !win.isMinimized() && !win.isFullScreen() && !win.isMaximized() && ctx.prefs.set(BOUNDS, win.getBounds()), 500);
    };
    win.on('move', save);
    win.on('resize', save);
    win.on('closed', () => {
      this.win = null;
      this.ready = false;
      this.board.show('');
      this.onClosed('closed');
      this.onChange();
    });
    return win;
  }
}

module.exports = { MainWindow, PAGE, BOUNDS };
