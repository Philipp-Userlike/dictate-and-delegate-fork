'use strict';
// The main process's side of the hidden audio window (src/renderer/audio.js): the microphone as
// a stream of 20 ms PCM frames, and playback the core's voice code can drive.

const path = require('path');
const { BrowserWindow, desktopCapturer, ipcMain, systemPreferences } = require('electron');
const { name: NAME } = require('./flavor');
const { deferred, withTimeout } = require('../core/util');

class AudioBridge {
  /** platform: what each system needs (src/platform/index.js). */
  constructor({ log = () => {}, platform = require('../platform').create({ log }) } = {}) {
    this.log = log;
    this.platform = platform;
    this.seq = 0;
    this.waiting = new Map();
    this.players = new Map();
    this.onFrame = null;
    this.onMicError = null;
    this.readyGate = deferred();
    this.win = new BrowserWindow({
      show: false,
      width: 200,
      height: 100,
      webPreferences: {
        preload: path.join(__dirname, '..', 'renderer', 'preload.js'),
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false,
        autoplayPolicy: 'no-user-gesture-required',
      },
    });
    // What the computer plays: Chromium records it for a screen capture (macOS: a Core Audio tap,
    // Windows: a loopback of the output, Linux: PulseAudio's or PipeWire's monitor). It wants a
    // picture with it, which the audio window (renderer/audio.js) stops at once. On Linux that is
    // the hidden window's own, so no desktop asks which screen to share.
    this.win.webContents.session.setDisplayMediaRequestHandler((request, callback) => {
      if (platform.systemSound().video === 'self') return callback({ video: request.frame, audio: 'loopback' });
      // callback() without streams refuses it; the audio window then says how to allow it.
      desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }).then(
        (sources) => {
          if (sources.length) return callback({ video: sources[0], audio: 'loopback' });
          log(`audio: ${platform.system} lists no screen: recording ${platform.systemSound().name} isn't allowed (yet)`);
          callback();
        },
        (e) => {
          log(`audio: no screen to capture ${platform.systemSound().name} with (${e.message})`);
          callback();
        },
      );
    });
    this.win.loadFile(path.join(__dirname, '..', 'renderer', 'audio.html'), { query: { app: NAME } });
    this.win.webContents.on('console-message', (e) => {
      const level = e.level !== undefined ? e.level : 'info';
      if (level === 'warning' || level === 'error' || level === 2 || level === 3) log(`audio window: ${e.message}`);
    });
    this.win.webContents.on('render-process-gone', (_e, d) => {
      log(`audio window gone: ${d.reason}; reloading it`);
      this.readyGate = deferred();
      for (const [id, p] of this.players) {
        this.players.delete(id);
        if (p.callbacks.onEnded) p.callbacks.onEnded(false, 'the audio window stopped');
      }
      if (this.onMicError) this.onMicError('the audio window stopped');
      if (this.sink) this.sink.failed('The sound stopped (the audio part of the app had to start again).');
      if (this.onMixError) this.onMixError('The sound stopped (the audio part of the app had to start again). It is paused; press Resume to go on.', true);
      if (!this.win.isDestroyed()) this.win.webContents.reload();
    });
    // A closed window's messages still arrive (in flight as the app quits): not its, never "Object
    // has been destroyed" (seen when quitting during a call).
    const mine = (e) => !this.win.isDestroyed() && e.sender === this.win.webContents;
    ipcMain.on('audio:ready', (e) => mine(e) && this.readyGate.resolve());
    ipcMain.on('mic:frame', (e, bytes) => {
      if (!mine(e) || !this.onFrame) return;
      this.onFrame(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    });
    ipcMain.on('mic:error', (e, why) => mine(e) && this.onMicError && this.onMicError(why));
    ipcMain.on('mix:frame', (e, bytes) => {
      if (!mine(e) || !this.onMixFrame) return;
      this.onMixFrame(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    });
    ipcMain.on('mix:error', (e, why) => mine(e) && this.onMixError && this.onMixError(why));
    ipcMain.on('listen:frame', (e, bytes, byComputer) => mine(e) && this.sink && this.sink.frame(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), !!byComputer));
    ipcMain.on('listen:failed', (e, why) => mine(e) && this.sink && this.sink.failed(why));
    ipcMain.on('listen:warning', (e, why) => {
      if (!mine(e) || !this.sink) return;
      const said = why === 'silent' ? 'The microphone gets only silence: it is muted, or another program or the system keeps it. Nothing is written down meanwhile.' : why;
      if (said) log('audio: ' + said);
      if (this.sink.warning) this.sink.warning(said);
    });
    ipcMain.on('listen:computer-stopped', (e, why) => mine(e) && this.sink && this.sink.computerStopped && this.sink.computerStopped(this.computerProblem(why) + ' The microphone goes on.'));
    ipcMain.on('media:button', (e, action) => mine(e) && this.onMediaButton && this.onMediaButton(action));
    for (const ch of ['listen:done', 'mic:started', 'mix:started', 'mic:devices', 'speak:voices'])
      ipcMain.on(ch, (e, id, value) => {
        if (!mine(e)) return;
        const w = this.waiting.get(id);
        if (w) {
          this.waiting.delete(id);
          w.resolve(value);
        }
      });
    ipcMain.on('play:event', (e, id, what, a, b) => {
      if (!mine(e)) return;
      const p = this.players.get(id);
      if (!p) return;
      if (what === 'pos') {
        p.positionMs = a;
        p.isPlaying = b;
      } else if (what === 'started') {
        p.startedAt = Date.now();
        p.isPlaying = true;
        p.callbacks.onStarted && p.callbacks.onStarted(p.durationMs ? p.durationMs() : 0);
      } else if (what === 'range') {
        p.chars = a;
        p.callbacks.onRange && p.callbacks.onRange(a);
      } else if (what === 'ended') {
        p.isPlaying = false;
        this.players.delete(id);
        if (b && b !== 'stopped') this.log(`audio: playback ended: ${b}`);
        p.callbacks.onEnded && p.callbacks.onEnded(!!a, b);
      }
    });
  }

  ready() {
    return withTimeout(this.readyGate.promise, 15000, 'the audio window did not start');
  }

  ask(channel, ...args) {
    return this.askWithin(10000, channel, ...args);
  }

  async askWithin(ms, channel, ...args) {
    await this.ready();
    if (this.win.isDestroyed()) throw new Error('The audio window is closed (the app is quitting).');
    const id = ++this.seq;
    const d = deferred();
    this.waiting.set(id, d);
    this.win.webContents.send(channel, id, ...args);
    return withTimeout(d.promise, ms, channel + ' did not answer').finally(() => this.waiting.delete(id));
  }

  /**
   * Opens the microphone: frames (Buffer, 640 bytes = 20 ms of 16 kHz mono PCM16LE) go to onFrame.
   * call: echo cancelling, noise suppression and gain control on (hands-free); off for dictation.
   */
  async micStart({ call = false, deviceId = '' }, onFrame, onError) {
    // Asked first, so the first recording doesn't get silence while macOS's prompt is up.
    if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('microphone') === 'not-determined')
      await systemPreferences.askForMediaAccess('microphone');
    this.onFrame = onFrame;
    this.onMicError = onError;
    let r;
    try {
      r = await this.ask('mic:start', { call, deviceId });
    } catch (e) {
      this.micStop(); // It may still open late: closed again.
      throw e;
    }
    if (r && r.error) {
      this.onFrame = null;
      const err = new Error(r.error === 'microphone-denied' ? NAME + ' may not use the microphone. Allow it in System Settings → Privacy & Security → Microphone.' : r.error);
      err.code = r.error;
      throw err;
    }
    this.log(`audio: microphone on (${r.label || 'default'}, ${r.rate} Hz, ${call ? 'call' : 'dictation'} mode)`);
    return r;
  }

  micStop() {
    this.onFrame = null;
    this.onMicError = null;
    if (!this.win.isDestroyed()) this.win.webContents.send('mic:stop');
  }

  /**
   * The microphone and what the Mac plays, for one listener at a time: mixed (the live transcript),
   * 20 ms frames of 16 kHz mono PCM16LE to onFrame(pcm); or with pair (the translator) kept apart,
   * onFrame(mic, system), null for a source not asked for. Runs alongside a dictation or call on the
   * microphone of its own. what: whose it is, for the one that comes second.
   */
  async mixStart({ deviceId = '', pair = false, mic = true, system = true, echo = false, what = 'live transcript' }, onFrame, onError) {
    if (this.mixFor && this.mixFor !== what) throw new Error(`The ${this.mixFor} is running. Pause it first.`);
    this.mixFor = what;
    const free = () => this.mixFor === what && (this.mixFor = '');
    if (mic && process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('microphone') === 'not-determined')
      await systemPreferences.askForMediaAccess('microphone');
    this.onMixFrame = pair ? (b) => onFrame(mic ? b.subarray(0, 640) : null, system ? b.subarray(640, 1280) : null) : onFrame;
    this.onMixError = onError;
    let r;
    try {
      r = await this.askWithin(120_000, 'mix:start', { deviceId, pair, mic, system, echo }); // macOS may ask to allow it first.
    } catch (e) {
      this.mixStop(what);
      throw e;
    }
    if (r && r.error) {
      this.onMixFrame = null;
      free();
      const e = new Error(
        r.error === 'microphone-denied'
          ? NAME + ' may not use the microphone. Allow it in System Settings → Privacy & Security → Microphone.'
          : r.error === 'system-audio-denied'
            ? NAME + " may not record what the Mac plays. Allow it in System Settings → Privacy & Security → Screen & System Audio Recording. macOS then asks to quit and reopen the app; after that, press Start again."
            : r.error,
      );
      e.code = r.error;
      throw e;
    }
    this.log(`audio: ${what} on (${[mic && (r.label || 'default microphone'), system && "the Mac's sound"].filter(Boolean).join(' and ')}, ${r.rate} Hz${r.own === undefined ? '' : ', own sound left out: ' + r.own})`);
    return r;
  }

  mixStop(what = 'live transcript') {
    if (this.mixFor && this.mixFor !== what) return; // Somebody else's.
    this.mixFor = '';
    this.onMixFrame = null;
    this.onMixError = null;
    if (!this.win.isDestroyed()) this.win.webContents.send('mix:stop');
  }

  // ------------------------------------------------------------ one recording (ChatAudio's part)

  /** Why the computer's sound isn't there, in a sentence. */
  computerProblem(why) {
    const p = this.platform, name = p.systemSound().name;
    const cap = p.caps().systemSound;
    if (!cap.ok) return cap.why;
    if (why === 'system-audio-denied')
      return p.platform === 'darwin'
        ? `${NAME} may not record what the Mac plays. Allow it in System Settings → Privacy & Security → Screen & System Audio Recording. If macOS then asks to quit and reopen the app, do that.`
        : `${p.system} didn't give ${name}.`;
    if (why === 'ended') return `${name[0].toUpperCase()}${name.slice(1)} is no longer recorded: ${p.platform === 'darwin' ? 'macOS stopped it (was the permission withdrawn?)' : 'the output it came from is gone'}.`;
    if (why === 'system-audio-none') return `There is no sound output on ${p.computer} to record.`;
    return `${name[0].toUpperCase()}${name.slice(1)} can't be recorded (${why}).`;
  }

  micProblem(why) {
    const p = this.platform;
    if (why === 'microphone-denied') return `${NAME} may not use the microphone. Allow it in ${{ darwin: 'System Settings → Privacy & Security → Microphone', win32: 'Settings → Privacy & security → Microphone ("Let desktop apps access your microphone")' }[p.platform] || "your desktop's settings"}.`;
    if (why === 'microphone-busy') return "The microphone can't be opened. Another program may be using it.";
    if (why === 'microphone-none') return `There is no microphone on ${p.computer}.`;
    return why;
  }

  /**
   * One stream of 20 ms frames (640 bytes, 16 kHz mono PCM16LE) that hears the microphone, what the
   * computer plays, or both. sink, as ChatAudio.Sink: frame(pcm, byComputer), failed(why): the
   * recording can't go on; warning(why): what's wrong right now, '' when it's over;
   * computerStopped(why): the microphone goes on. call: the app speaks meanwhile, so its own voice
   * is kept out of the microphone.
   * Resolves to { label, computer: '' or why the computer's sound isn't there (the microphone records all the same) }.
   */
  async listenStart({ deviceId = '', call = false, mic = true, computer = false } = {}, sink) {
    if (this.sink) throw new Error('A recording is running already.');
    if (mic && this.platform.permissions().microphone === 'not-determined') await this.platform.askMicrophone();
    this.sink = sink;
    const can = this.platform.caps().systemSound.ok;
    let r;
    try {
      r = await this.askWithin(computer ? 120_000 : 15_000, 'listen:start', { deviceId, call, mic, computer: computer && can }); // macOS may ask first.
    } catch (e) {
      this.listenStop();
      throw e;
    }
    if (r.error) {
      this.sink = null;
      throw Object.assign(new Error(this.micProblem(r.error)), { code: r.error });
    }
    const without = computer && (can ? r.computer : 'not here');
    if (r.instead) this.log("audio: the chosen microphone isn't there; using the default one");
    this.log(`audio: listening (${[mic && (r.label || 'default microphone'), computer && !without && this.platform.systemSound().name].filter(Boolean).join(' and ')}${call ? ', call' : ''})`);
    if (without) this.log(`audio: without ${this.platform.systemSound().name}: ${without}`);
    return { label: r.label, instead: r.instead, computer: without ? this.computerProblem(without) : '' };
  }

  /** While it runs: { computer: true | false }, { mic: true | false }, { deviceId }. Resolves to '' or why not; the rest goes on either way. */
  async listenSwitch(change) {
    if (change.computer && !this.platform.caps().systemSound.ok) return this.computerProblem('');
    const r = await this.askWithin(change.computer ? 120_000 : 15_000, 'listen:switch', change);
    if (!r.error) this.log(`audio: now ${[r.mic && (r.label || 'microphone'), r.computer && this.platform.systemSound().name].filter(Boolean).join(' and ') || 'nothing'}`);
    return !r.error ? '' : change.computer ? this.computerProblem(r.error) : this.micProblem(r.error);
  }

  listenStop() {
    this.sink = null;
    if (!this.win.isDestroyed()) this.win.webContents.send('listen:stop');
  }

  micDevices() {
    return this.ask('mic:devices').catch(() => []);
  }

  voices() {
    return this.ask('speak:voices').catch(() => []);
  }

  /** The headset's play/pause button goes to fn while on (during a call), through Now Playing. */
  mediaButtons(fn) {
    this.onMediaButton = fn;
    if (!this.win.isDestroyed()) this.win.webContents.send(fn ? 'media:on' : 'media:off');
  }

  /** Keeps the output awake, silently, for a call (Settings → Hands-free → Keep the call audio open). */
  openCall() {
    if (!this.win.isDestroyed()) this.win.webContents.send('audio:open');
  }

  closeCall() {
    if (!this.win.isDestroyed()) this.win.webContents.send('audio:close');
  }

  /**
   * Starts playing a stream of audio. format: {type: 'mp3'|'pcm', rate, channels, warmMs}.
   * Returns a handle: push(bytes), end(), stop(), playedMs(), playing(). callbacks: onStarted(ms),
   * onEnded(played, why). durationMs(): how long it is, asked when it starts.
   */
  play(format, callbacks = {}, durationMs) {
    const id = 'p' + ++this.seq;
    const p = { callbacks, durationMs, positionMs: 0, isPlaying: false, chars: 0 };
    this.players.set(id, p);
    const send = (...a) => !this.win.isDestroyed() && this.win.webContents.send(...a);
    send('play:start', id, format);
    return {
      id,
      push: (bytes) => send('play:chunk', id, bytes),
      end: () => send('play:end', id),
      stop: () => send('play:stop', id),
      playedMs: () => p.positionMs,
      playing: () => p.isPlaying,
    };
  }

  /** What play() plays waits where it is (on), or goes on; speak() reads on. */
  softer(on) {
    if (!this.win.isDestroyed()) this.win.webContents.send('play:softer', on);
  }

  hold(on) {
    if (!this.win.isDestroyed()) this.win.webContents.send('play:hold', on);
  }

  /** The Mac's own voice. callbacks: onStarted(), onRange(charIndex), onEnded(played, why). */
  speak(text, callbacks = {}, voiceName = '') {
    const id = 's' + ++this.seq;
    const p = { callbacks, positionMs: 0, isPlaying: false, chars: 0 };
    this.players.set(id, p);
    if (!this.win.isDestroyed()) this.win.webContents.send('speak:start', id, text, voiceName);
    return {
      id,
      stop: () => !this.win.isDestroyed() && this.win.webContents.send('speak:stop'),
      playing: () => p.isPlaying,
      chars: () => p.chars,
    };
  }

  /** A short sound: 16-bit mono PCM at this rate. */
  tone(pcm, rate) {
    if (!this.win.isDestroyed()) this.win.webContents.send('tone', pcm, rate);
  }
}

module.exports = { AudioBridge };
