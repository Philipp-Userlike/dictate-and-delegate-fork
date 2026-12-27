'use strict';
// What a Wayland desktop lets an app do for others, through its portals (org.freedesktop.portal.*):
// a shortcut of its own (GlobalShortcuts: KDE Plasma, Hyprland; not used on GNOME, see linux.js), and pressing keys in
// the program in front, once you allowed that (RemoteDesktop: GNOME, KDE). Whoever has none of it
// (Sway) gets the command to set as a shortcut, and copied text.

const { DBus, V } = require('./dbus');

const BUS = 'org.freedesktop.portal.Desktop', PATH = '/org/freedesktop/portal/desktop';
const iface = (name) => 'org.freedesktop.portal.' + name;
/** A question on the screen waits for you. */
const ASKED_MS = 5 * 60_000;
const KEY = { shift: 0xffe1, insert: 0xff63 };

/** Electron's name for a shortcut in the words of the desktops' shortcut specification. */
function trigger(accelerator) {
  const parts = accelerator.split('+'), key = parts.pop();
  const mods = parts.map((p) => ({ super: 'LOGO', meta: 'LOGO', shift: 'SHIFT', control: 'CTRL', ctrl: 'CTRL', commandorcontrol: 'CTRL', alt: 'ALT', option: 'ALT' })[p.toLowerCase()] || p.toUpperCase());
  return [...mods, key.length === 1 ? key.toLowerCase() : { Space: 'space', Enter: 'Return', Esc: 'Escape', Up: 'Up', PageUp: 'Prior', PageDown: 'Next' }[key] || key].join('+');
}

class Portal {
  /** appId: the name of the app's .desktop file, by which the desktop knows it. */
  constructor({ appId, log = () => {}, open = () => DBus.open() }) {
    Object.assign(this, { appId, log, open, bus: null, can: { shortcuts: false, typing: false }, serial: 0, session: null });
  }

  /** Which of the two this desktop has. Never throws; nothing is asked of you. */
  async look() {
    try {
      const bus = await this.connect();
      const has = (name) => bus.property(BUS, PATH, iface(name), 'version').then(Number, () => 0);
      const [shortcuts, typing] = await Promise.all([has('GlobalShortcuts'), has('RemoteDesktop')]);
      this.can = { shortcuts: shortcuts > 0, typing: typing > 0 };
      this.log(`portal: shortcuts ${shortcuts || 'no'}, typing ${typing || 'no'}`);
    } catch (e) {
      this.log(`portal: none (${e.message})`);
    }
    return this.can;
  }

  async connect() {
    if (this.bus && !this.bus.dead) return this.bus;
    const bus = await this.open();
    // Who asks: an app that wasn't started from its menu entry isn't known otherwise. Newer portals only.
    await bus.call(BUS, PATH, 'org.freedesktop.host.portal.Registry', 'Register', 'sa{sv}', [this.appId, {}]).catch((e) => this.log(`portal: not registered as ${this.appId} (${e.message})`));
    await bus.match(`type='signal',sender='${BUS}'`);
    this.bus = bus;
    return bus;
  }

  token() {
    return `dd${process.pid}_${++this.serial}`;
  }

  /** One request, and what the desktop, or you on its question, answered. */
  async ask(name, method, sig, args, options = {}) {
    const bus = await this.connect(), token = this.token();
    const path = `${PATH}/request/${bus.name.slice(1).replace(/\./g, '_')}/${token}`;
    let done;
    const answer = new Promise((resolve, reject) => {
      const timer = setTimeout(() => done(reject, new Error('no answer to the question on the screen')), ASKED_MS);
      const gone = () => done(reject, new Error('the desktop closed the connection'));
      const heard = (s) => {
        if (s.member !== 'Response' || s.path !== path) return;
        const [code, results] = s.args;
        if (code) done(reject, Object.assign(new Error(code === 1 ? 'you said no' : 'the desktop ended it'), { refused: code === 1 }));
        else done(resolve, results);
      };
      done = (how, v) => {
        clearTimeout(timer);
        bus.off('signal', heard);
        bus.off('close', gone);
        how(v);
      };
      bus.on('signal', heard);
      bus.on('close', gone);
    });
    answer.catch(() => {});
    try {
      await bus.call(BUS, PATH, iface(name), method, sig, [...args, { ...options, handle_token: V('s', token) }], { ms: 30_000 });
    } catch (e) {
      done(() => {});
      throw e;
    }
    return answer;
  }

  async newSession(name) {
    const r = await this.ask(name, 'CreateSession', 'a{sv}', [], { session_handle_token: V('s', this.token()) });
    return r.session_handle;
  }

  closeSession(path) {
    return this.bus && !this.bus.dead ? this.bus.call(BUS, path, iface('Session'), 'Close').catch(() => {}) : undefined;
  }

  /**
   * The app's shortcuts, all at once: [{ id, description, accelerator }]. GNOME asks you the first time.
   * press(id) on each press. Returns { id: the keys as the desktop says them }: it may have others,
   * for you can change them in its settings.
   */
  async shortcuts(list, press) {
    if (this.session) await this.closeSession(this.session);
    this.session = null;
    if (this.heard) this.bus.off('signal', this.heard);
    if (!list.length) return {};
    const session = await this.newSession('GlobalShortcuts');
    const r = await this.ask('GlobalShortcuts', 'BindShortcuts', 'oa(sa{sv})sa{sv}', [session, list.map((s) => [s.id, { description: V('s', s.description), preferred_trigger: V('s', trigger(s.accelerator)) }]), '']);
    this.session = session;
    this.heard = (s) => s.member === 'Activated' && s.args[0] === session && press(s.args[1]);
    this.bus.on('signal', this.heard);
    return Object.fromEntries((r.shortcuts || []).map(([id, o]) => [id, o.trigger_description || '']));
  }

  /**
   * A session in which keys may be pressed. With the token of an earlier yes nothing is asked.
   * Returns { press(...keysyms), close(), token }: the token is for the next time, once only.
   */
  async typing(token = '') {
    const session = await this.newSession('RemoteDesktop');
    try {
      await this.ask('RemoteDesktop', 'SelectDevices', 'oa{sv}', [session], { types: V('u', 1 /* keyboard */), persist_mode: V('u', 2 /* until you take it back */), ...(token ? { restore_token: V('s', token) } : {}) });
      const r = await this.ask('RemoteDesktop', 'Start', 'osa{sv}', [session, '']);
      if (!(r.devices & 1)) throw Object.assign(new Error('the keyboard was not allowed'), { refused: true });
      const key = (sym, down) => this.bus.call(BUS, PATH, iface('RemoteDesktop'), 'NotifyKeyboardKeysym', 'oa{sv}iu', [session, {}, sym, down ? 1 : 0]);
      return {
        token: r.restore_token || '',
        async press(...syms) {
          for (const s of syms) await key(s, true);
          for (const s of syms.reverse()) await key(s, false);
        },
        close: () => this.closeSession(session),
      };
    } catch (e) {
      this.closeSession(session);
      throw e;
    }
  }
}

module.exports = { Portal, trigger, KEY };
