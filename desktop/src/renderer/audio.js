'use strict';
// The hidden audio window: the microphone (as 16 kHz PCM frames for the core), reply playback
// (streamed MP3 through Media Source, streamed PCM through Web Audio), the Mac's own voice
// (speechSynthesis) and the hands-free sounds. Everything runs in one renderer, so Chromium's echo
// cancellation hears the replies it plays and keeps them out of the microphone during calls.

// window.dd comes from preload.js.

// ------------------------------------------------------------------ microphone

let mic = null;
/** Counts starts and stops: a stop that comes while a start still waits for the microphone wins. */
let micTurn = 0;

async function micStart({ call = false, deviceId = '' } = {}) {
  const stopping = micStop();
  const turn = ++micTurn; // Taken before waiting: a stop that comes meanwhile wins.
  await stopping;
  const constraints = {
    channelCount: 1,
    // A call is like Android's VOICE_COMMUNICATION: echo cancelling, noise suppression and gain
    // control. Dictation is like its MIC source: the raw signal, which speech models prefer.
    echoCancellation: call,
    noiseSuppression: call,
    autoGainControl: call,
  };
  if (deviceId) constraints.deviceId = { exact: deviceId };
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: constraints });
  } catch (e) {
    // The chosen microphone isn't there (AirPods away): the default one rather than nothing.
    if (!deviceId || !['OverconstrainedError', 'NotFoundError'].includes(e && e.name)) throw e;
    console.warn('microphone ' + deviceId + ' unavailable (' + e.name + '): using the default one');
    delete constraints.deviceId;
    stream = await navigator.mediaDevices.getUserMedia({ audio: constraints });
  }
  if (turn !== micTurn) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error('stopped');
  }
  let ctx;
  let source;
  try {
    ctx = new AudioContext({ sampleRate: 16000, latencyHint: 'interactive' });
    source = ctx.createMediaStreamSource(stream);
  } catch {
    if (ctx) ctx.close();
    ctx = new AudioContext({ latencyHint: 'interactive' });
    source = ctx.createMediaStreamSource(stream);
  }
  await ctx.audioWorklet.addModule('mic-worklet.js');
  const node = new AudioWorkletNode(ctx, 'mic-frames', { numberOfInputs: 1, numberOfOutputs: 0 });
  node.port.onmessage = (e) => dd.send('mic:frame', new Uint8Array(e.data));
  source.connect(node);
  const track = stream.getAudioTracks()[0];
  track.onended = () => dd.send('mic:error', 'The microphone stopped (it was unplugged or taken by another app).');
  if (turn !== micTurn) {
    stream.getTracks().forEach((t) => t.stop());
    ctx.close();
    throw new Error('stopped');
  }
  mic = { stream, ctx, node, source };
  return { rate: ctx.sampleRate, label: track.label, settings: track.getSettings() };
}

async function micStop() {
  micTurn++;
  const m = mic;
  mic = null;
  if (!m) return;
  try {
    m.source.disconnect();
    m.node.port.onmessage = null;
    m.stream.getTracks().forEach((t) => t.stop());
    await m.ctx.close();
  } catch {
    /* Already gone. */
  }
}

dd.on('mic:start', async (id, opts) => {
  try {
    dd.send('mic:started', id, await micStart(opts));
  } catch (e) {
    dd.send('mic:started', id, { error: (e && (e.name === 'NotAllowedError' ? 'microphone-denied' : e.message)) || String(e) });
  }
});
dd.on('mic:stop', () => micStop());

// ------------------------------------------------------------------ the live transcript's mix

// The microphone (the raw signal) and what the Mac plays, summed into one stream of frames: the
// live transcript tells speakers apart by voice, not by where they come from. The translator takes
// them as a pair instead (pair: true), which says for certain who spoke, and may want only one of them.
let mix = null;
let mixTurn = 0;

async function mixStart({ deviceId = '', pair = false, mic: wantsMic = true, system: wantsSystem = true, echo = false } = {}) {
  await mixStop();
  const turn = mixTurn;
  // echo: the app reads aloud meanwhile, so its own voice is kept out of the microphone.
  const constraints = { channelCount: 1, echoCancellation: echo, noiseSuppression: false, autoGainControl: false };
  if (deviceId) constraints.deviceId = { ideal: deviceId };
  const micStream = wantsMic ? await navigator.mediaDevices.getUserMedia({ audio: constraints }) : null;
  const stopMic = () => micStream && micStream.getTracks().forEach((t) => t.stop());
  let system = null;
  if (wantsSystem) {
    let screen;
    try {
      // Without what this app plays itself, where Chromium can (the translation read aloud).
      screen = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: pair ? { restrictOwnAudio: true } : true });
    } catch (e) {
      stopMic();
      console.warn("the Mac's sound: " + (e && e.name) + ' ' + (e && e.message));
      throw new Error('system-audio-denied');
    }
    screen.getVideoTracks().forEach((t) => t.stop()); // Only its sound is wanted.
    system = screen.getAudioTracks()[0];
    if (!system) {
      stopMic();
      throw new Error("macOS gave no sound from the Mac. Check System Settings → Privacy & Security → Screen & System Audio Recording, then press Start again.");
    }
  }
  if (turn !== mixTurn) {
    stopMic();
    if (system) system.stop();
    throw new Error('stopped');
  }
  const ctx = new AudioContext({ sampleRate: 16000, latencyHint: 'interactive' });
  await ctx.audioWorklet.addModule(pair ? 'pair-worklet.js' : 'mic-worklet.js');
  if (turn !== mixTurn) {
    // Stopped while that loaded: nothing may stay open.
    stopMic();
    if (system) system.stop();
    await ctx.close();
    throw new Error('stopped');
  }
  const node = pair
    ? new AudioWorkletNode(ctx, 'pair-frames', { numberOfInputs: 2, numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' })
    : new AudioWorkletNode(ctx, 'mic-frames', { numberOfInputs: 1, numberOfOutputs: 0 });
  node.port.onmessage = (e) => dd.send('mix:frame', new Uint8Array(e.data));
  const streams = [micStream, system && new MediaStream([system])];
  const sources = [];
  // Into one input, Web Audio sums them (the worklet clips what goes over); as a pair each has its own.
  streams.forEach((stream, i) => {
    if (!stream) return;
    const s = ctx.createMediaStreamSource(stream);
    s.connect(node, 0, pair ? i : 0);
    sources.push(s);
  });
  const micTrack = micStream && micStream.getAudioTracks()[0];
  if (micTrack) micTrack.onended = () => dd.send('mix:error', 'The microphone stopped (it was unplugged or taken by another app). It is paused; press Resume to go on.');
  if (system) system.onended = () => dd.send('mix:error', "macOS stopped recording what the Mac plays (was the permission withdrawn?). It is paused; press Resume to go on.");
  mix = { tracks: [micTrack, system].filter(Boolean), ctx, node, sources };
  return { rate: ctx.sampleRate, label: micTrack ? micTrack.label : '', own: system ? (system.getSettings() || {}).restrictOwnAudio : undefined };
}

async function mixStop() {
  mixTurn++;
  const m = mix;
  mix = null;
  if (!m) return;
  try {
    for (const s of m.sources) s.disconnect();
    m.node.port.onmessage = null;
    for (const t of m.tracks) {
      t.onended = null;
      t.stop();
    }
    await m.ctx.close();
  } catch {
    /* Already gone. */
  }
}

dd.on('mix:start', async (id, opts) => {
  try {
    dd.send('mix:started', id, await mixStart(opts));
  } catch (e) {
    dd.send('mix:started', id, { error: (e && (e.name === 'NotAllowedError' ? 'microphone-denied' : e.message)) || String(e) });
  }
});
dd.on('mix:stop', () => mixStop());
dd.on('mic:devices', async (id) => {
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    dd.send('mic:devices', id, all.filter((d) => d.kind === 'audioinput').map((d) => ({ id: d.deviceId, label: d.label })));
  } catch {
    dd.send('mic:devices', id, []);
  }
});

// ------------------------------------------------------------------ one recording: microphone and computer

// A recording hears the microphone, what the computer plays, or both, and either can be switched
// while it runs. One audio graph stays open the whole time, so switching the computer's sound (or
// losing it, or changing the microphone) never costs a frame of the other: silence takes its place.
let listen = null;
/** The recording whose microphones are still being opened. Its stand-in may record already, so a stop closes it too. */
let opening = null;
let listenTurn = 0;

/** The microphone's stream; the default one when the chosen one isn't there (said in a warning). */
async function openMic({ deviceId = '', call = false }) {
  const constraints = { channelCount: 1, echoCancellation: call, noiseSuppression: call, autoGainControl: call };
  try {
    return { stream: await navigator.mediaDevices.getUserMedia({ audio: deviceId ? { ...constraints, deviceId: { exact: deviceId } } : constraints }), instead: false };
  } catch (e) {
    if (!deviceId || !['OverconstrainedError', 'NotFoundError', 'NotReadableError'].includes(e && e.name)) throw e;
    return { stream: await navigator.mediaDevices.getUserMedia({ audio: constraints }), instead: true };
  }
}

/**
 * The stand-in: the computer's own microphone, when the wanted one is a Bluetooth headset's: opening that takes about
 * a second, and then it gives silence for another while the headset changes over from playing to talking.
 */
async function findStandIn(deviceId) {
  const inputs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
  const wanted = inputs.find((d) => d.deviceId === deviceId) || inputs.find((d) => d.deviceId === 'default');
  if (!wanted || !/\(Bluetooth/.test(wanted.label)) return null;
  return inputs.find((d) => d.deviceId !== 'default' && /\(Built-in\)/.test(d.label)) || null;
}

/** Records with the computer's own microphone until the headset's is awake (listen-worklet.js says when). */
async function addStandIn(l, turn) {
  const device = await findStandIn(l.opts.deviceId);
  if (!device) return;
  const { stream } = await openMic({ deviceId: device.deviceId, call: l.opts.call });
  if (turn !== listenTurn || l.closed) return stream.getTracks().forEach((t) => t.stop());
  const source = l.ctx.createMediaStreamSource(stream);
  source.connect(l.node, 0, 2);
  l.standIn = { stream, source };
  l.node.port.postMessage({ standIn: true });
  l.hear();
  console.warn(`${device.label} records until the headset's microphone is awake`);
}

/** Its stream, still open, no longer as a stand-in; null when there is none. */
function takeStandIn(l) {
  const s = l.standIn;
  l.standIn = null;
  if (!s) return null;
  l.node.port.postMessage({ standIn: false });
  s.source.disconnect();
  return s.stream;
}

function dropStandIn(l) {
  const stream = takeStandIn(l);
  if (stream) stream.getTracks().forEach((t) => t.stop());
}

/** What the computer plays, without what this app plays itself where Chromium can leave that out. */
async function openComputer() {
  let screen;
  try {
    screen = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { restrictOwnAudio: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  } catch (e) {
    console.warn("the computer's sound: " + (e && e.name) + ' ' + (e && e.message));
    throw new Error('system-audio-denied');
  }
  screen.getVideoTracks().forEach((t) => t.stop()); // Only its sound is wanted.
  const track = screen.getAudioTracks()[0];
  if (!track) throw new Error('system-audio-none');
  // How macOS says no: a track that has ended before it began.
  if (track.readyState === 'ended') throw new Error('system-audio-denied');
  return track;
}

const micProblem = (e) => (e && (e.name === 'NotAllowedError' ? 'microphone-denied' : e.name === 'NotFoundError' ? 'microphone-none' : e.name === 'NotReadableError' ? 'microphone-busy' : e.message)) || String(e);

async function listenStart({ deviceId = '', call = false, mic = true, computer = false } = {}) {
  await listenStop();
  const turn = listenTurn;
  const l = { mic: null, computer: null, opts: { deviceId, call }, want: { mic, computer }, silent: 0, warned: false };
  // It plays nothing, so it opens no output: waking a Bluetooth headset's holds up every microphone for half a second.
  const ctx = (l.ctx = new AudioContext({ sampleRate: 16000, latencyHint: 'interactive', sinkId: { type: 'none' } }));
  opening = l;
  const over = () => {
    if (turn === listenTurn) return;
    dropListen(l);
    throw new Error('stopped');
  };
  try {
    await ctx.audioWorklet.addModule('listen-worklet.js');
    over();
    l.node = new AudioWorkletNode(ctx, 'listen-frames', { numberOfInputs: 3, numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' });
    const result = { rate: ctx.sampleRate, label: '', computer: '', instead: false };
    l.hear = () => {
      l.node.port.onmessage = (e) => {
        if (e.data.awake) {
          dropStandIn(l);
          return console.warn("the headset's microphone is awake");
        }
        dd.send('listen:frame', new Uint8Array(e.data.pcm), e.data.byComputer);
        return silence(l, e.data.silent);
      };
    };
    if (mic) {
      // Opened first: while the system opens a headset's microphone, a second one waits for it.
      await addStandIn(l, turn).catch((e) => console.warn("no microphone stands in for the headset's: " + micProblem(e)));
      over();
      const m = await openMic(l.opts).catch((e) => {
        const stream = takeStandIn(l); // The headset's can't be opened: the one that records already goes on.
        if (!stream) throw e;
        return { stream, instead: true };
      });
      over2(m.stream, turn, l);
      attachMic(l, m.stream);
      result.label = l.mic.track.label;
      result.instead = m.instead;
    }
    // The computer's sound is asked for second: without it the microphone still records.
    if (computer) result.computer = await addComputer(l, turn);
    over();
    l.hear();
    if (ctx.state === 'suspended') await ctx.resume();
    opening = null;
    listen = l;
    return result;
  } catch (e) {
    dropListen(l);
    throw e;
  }
}

/** Stopped while the microphone was opening: it mustn't stay open. */
function over2(stream, turn, l) {
  if (turn === listenTurn) return;
  stream.getTracks().forEach((t) => t.stop());
  dropListen(l);
  throw new Error('stopped');
}

function attachMic(l, stream) {
  const track = stream.getAudioTracks()[0];
  const source = l.ctx.createMediaStreamSource(stream);
  source.connect(l.node, 0, 0);
  l.mic = { stream, track, source };
  track.onended = () => micLost(l, 'The microphone was unplugged or taken by another program.');
}

function detachMic(l) {
  const m = l.mic;
  l.mic = null;
  if (!m) return;
  m.track.onended = null;
  m.source.disconnect();
  m.track.stop();
}

/** The microphone is gone in the middle of a recording: the default one takes over, and it's said. */
async function micLost(l, why) {
  detachMic(l);
  if (listen !== l) return;
  try {
    const stream = takeStandIn(l) || (await openMic({ ...l.opts, deviceId: '' })).stream;
    if (listen !== l || !l.want.mic || l.mic) return stream.getTracks().forEach((t) => t.stop());
    attachMic(l, stream);
    dd.send('listen:warning', `${why} It goes on with ${l.mic.track.label || 'another microphone'}.`);
  } catch (e) {
    if (listen === l) dd.send('listen:failed', `${why} (${micProblem(e)})`);
  }
}

/** Adds the computer's sound: '' or why it isn't there. */
async function addComputer(l, turn) {
  if (l.computer) return '';
  l.want.computer = true;
  let track;
  try {
    track = await openComputer();
  } catch (e) {
    return e.message;
  }
  if (turn !== listenTurn || !l.want.computer || l.computer) {
    track.stop();
    return turn === listenTurn ? '' : 'stopped';
  }
  const source = l.ctx.createMediaStreamSource(new MediaStream([track]));
  source.connect(l.node, 0, 1);
  l.computer = { track, source };
  track.onended = () => {
    dropComputer(l);
    if (listen === l) dd.send('listen:computer-stopped', 'ended');
  };
  return '';
}

function dropComputer(l) {
  l.want.computer = false;
  const c = l.computer;
  l.computer = null;
  if (!c) return;
  c.track.onended = null;
  c.source.disconnect();
  c.track.stop();
}

/** Two seconds of exact zeros from the microphone: it's muted, or the system gives it nothing. */
function silence(l, silent) {
  if (!l.mic) return;
  l.silent = silent ? l.silent + 1 : 0;
  const is = l.silent >= (l.opts.call ? 500 : 100);
  if (is === l.warned) return;
  l.warned = is;
  dd.send('listen:warning', is ? 'silent' : '');
}

function dropListen(l) {
  l.closed = true;
  detachMic(l);
  if (l.node) dropStandIn(l);
  dropComputer(l);
  if (l.node) l.node.port.onmessage = null;
  if (l.ctx && l.ctx.state !== 'closed') l.ctx.close().catch(() => {});
}

async function listenStop() {
  listenTurn++;
  for (const l of [listen, opening]) if (l) dropListen(l);
  listen = opening = null;
}

dd.on('listen:start', async (id, opts) => {
  try {
    dd.send('listen:done', id, await listenStart(opts));
  } catch (e) {
    dd.send('listen:done', id, { error: micProblem(e) });
  }
});
dd.on('listen:stop', () => listenStop());
/** Either source on or off while it runs. */
dd.on('listen:switch', async (id, { mic, computer, deviceId, call }) => {
  const l = listen;
  let error = l ? '' : 'stopped';
  try {
    if (l && computer === true) error = await addComputer(l, listenTurn);
    if (l && computer === false) dropComputer(l);
    const other = l && ((deviceId !== undefined && deviceId !== l.opts.deviceId) || (call !== undefined && call !== l.opts.call));
    if (l && deviceId !== undefined) l.opts.deviceId = deviceId;
    if (l && call !== undefined) l.opts.call = call;
    if (l && ((mic === true && !l.mic) || (other && l.mic)) && mic !== false) {
      l.want.mic = true;
      const m = await openMic(l.opts); // The new one is open before the old one goes.
      if (listen !== l || !l.want.mic) m.stream.getTracks().forEach((t) => t.stop());
      else {
        detachMic(l);
        attachMic(l, m.stream);
      }
    }
    if (l && mic === false) {
      l.want.mic = false;
      detachMic(l);
      dropStandIn(l);
      silence(l, false);
    }
  } catch (e) {
    error = micProblem(e);
  }
  dd.send('listen:done', id, { error, label: l && l.mic ? l.mic.track.label : '', mic: !!(l && l.mic), computer: !!(l && l.computer) });
});

// ------------------------------------------------------------------ playback

let out = null; // The context replies and sounds play on.
let held = false; // What plays waits (play:hold).
/** How loud replies are: SOFT while somebody seems to speak over one (play:softer). */
const SOFT = 0.25;
let volume = 1;
let replies = null; // Every PcmPlayer goes through it.
let keepOpen = null; // A silent source that keeps the output awake during a call.

function output() {
  if (!out || out.state === 'closed') {
    out = new AudioContext({ latencyHint: 'interactive' });
    replies = out.createGain();
    replies.gain.value = volume;
    replies.connect(out.destination);
  }
  if (out.state === 'suspended' && !held) out.resume();
  return out;
}

/** Keeps the audio output open (silent) for the whole call, so a reply's first sound comes out at once. */
/**
 * The headset's play/pause button during a call: AirPods and car buttons go to the app that's
 * "now playing", so a silent looping track makes the call that app, and its media session's
 * play/pause sends (Android: the call's media session).
 */
let nowPlaying = null;
function silentWav(seconds) {
  const rate = 8000, n = rate * seconds, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const str = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * 2, true);
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}
function mediaButtonsOn() {
  if (nowPlaying || !('mediaSession' in navigator)) return;
  nowPlaying = new Audio(silentWav(5));
  nowPlaying.loop = true;
  nowPlaying.play().catch(() => {});
  navigator.mediaSession.metadata = new MediaMetadata({ title: 'Recording', artist: new URLSearchParams(location.search).get('app') || 'Dictate & Delegate' });
  for (const action of ['play', 'pause', 'stop'])
    navigator.mediaSession.setActionHandler(action, () => {
      dd.send('media:button', action);
      if (nowPlaying && nowPlaying.paused) nowPlaying.play().catch(() => {}); // Stays "now playing".
    });
  navigator.mediaSession.playbackState = 'playing';
}
function mediaButtonsOff() {
  if (!nowPlaying) return;
  nowPlaying.pause();
  URL.revokeObjectURL(nowPlaying.src);
  nowPlaying = null;
  for (const action of ['play', 'pause', 'stop']) navigator.mediaSession.setActionHandler(action, null);
  navigator.mediaSession.playbackState = 'none';
}
dd.on('media:on', () => mediaButtonsOn());
dd.on('media:off', () => mediaButtonsOff());

dd.on('audio:open', () => {
  const ctx = output();
  if (keepOpen) return;
  const gain = ctx.createGain();
  gain.gain.value = 0;
  const osc = ctx.createOscillator();
  osc.connect(gain).connect(ctx.destination);
  osc.start();
  keepOpen = { osc, gain };
});
dd.on('audio:close', () => {
  if (!keepOpen) return;
  try {
    keepOpen.osc.stop();
  } catch {}
  keepOpen = null;
});

const players = new Map();

function report(id, what, ...args) {
  dd.send('play:event', id, what, ...args);
}

/** Silence first, so a route that wakes with the first sound loses silence instead of words. */
function warm(ms) {
  if (!ms || keepOpen) return Promise.resolve();
  const ctx = output();
  const buf = ctx.createBuffer(1, Math.max(1, Math.round((ctx.sampleRate * ms) / 1000)), ctx.sampleRate);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  return new Promise((resolve) => {
    src.onended = resolve;
    src.start();
  });
}

/** A streamed MP3 (OpenRouter's voices): Media Source plays it while it still comes in. */
class Mp3Player {
  constructor(id, warmMs) {
    this.id = id;
    this.queue = [];
    this.ended = false;
    this.done = false;
    this.started = false;
    this.audio = new Audio();
    this.audio.volume = volume;
    this.ms = new MediaSource();
    this.audio.src = URL.createObjectURL(this.ms);
    this.ready = new Promise((resolve) => this.ms.addEventListener('sourceopen', resolve, { once: true })).then(() => {
      this.sb = this.ms.addSourceBuffer('audio/mpeg');
      this.sb.mode = 'sequence';
      this.sb.addEventListener('updateend', () => this.pump());
      this.pump();
    });
    this.audio.addEventListener('playing', () => {
      if (this.started) return;
      this.started = true;
      report(id, 'started');
    });
    this.audio.addEventListener('ended', () => this.finish(true));
    this.audio.addEventListener('error', () => this.finish(false, 'The reply audio could not be played'));
    this.warmed = warm(warmMs);
    this.timer = setInterval(() => report(id, 'pos', Math.round(this.audio.currentTime * 1000), !this.audio.paused), 100);
  }

  add(bytes) {
    this.queue.push(bytes);
    this.pump();
  }

  end() {
    this.ended = true;
    this.pump();
  }

  pump() {
    if (!this.sb || this.sb.updating || this.done) return;
    if (this.queue.length) {
      try {
        this.sb.appendBuffer(this.queue.shift());
      } catch (e) {
        this.finish(false, e.message);
        return;
      }
      if (this.audio.paused && !this.playRequested) {
        this.playRequested = true;
        this.warmed.then(() => held || this.play());
      }
    } else if (this.ended && this.ms.readyState === 'open') {
      try {
        this.ms.endOfStream();
      } catch {}
    }
  }

  play() {
    this.audio.play().catch((e) => held || this.finish(false, e.message)); // Paused before it began: it plays later.
  }

  hold(on) {
    if (on) this.audio.pause();
    else if (this.playRequested) this.play();
  }

  stop() {
    this.finish(false, 'stopped');
  }

  finish(played, why) {
    if (this.done) return;
    this.done = true;
    clearInterval(this.timer);
    report(this.id, 'pos', Math.round(this.audio.currentTime * 1000), false);
    try {
      this.audio.pause();
    } catch {}
    URL.revokeObjectURL(this.audio.src);
    players.delete(this.id);
    report(this.id, 'ended', played, why || '');
  }
}

/** So much is gathered when streamed sound ran out. */
const REFILL_S = 0.4;

/** Streamed PCM (16-bit little-endian): each chunk is scheduled right after the one before. */
class PcmPlayer {
  constructor(id, rate, channels, warmMs) {
    this.id = id;
    this.rate = rate;
    this.channels = channels;
    this.ctx = output();
    this.rest = new Uint8Array(0);
    this.sources = new Set();
    this.at = 0;
    /** Seconds played before the sound last ran out: the wait for more isn't playing. */
    this.before = 0;
    this.started = false;
    this.ended = false;
    this.done = false;
    this.warmed = warm(warmMs).then(() => {
      this.at = Math.max(this.at, this.ctx.currentTime + 0.02);
      this.begin = this.at;
      this.flushPending();
    });
    this.pending = [];
    this.timer = setInterval(() => report(id, 'pos', this.playedMs(), this.playing()), 100);
  }

  playedMs() {
    if (!this.started) return 0;
    return Math.round((this.before + Math.max(0, Math.min(this.ctx.currentTime, this.at) - this.begin)) * 1000);
  }

  playing() {
    return this.started && !this.done && this.ctx.currentTime < this.at;
  }

  add(bytes) {
    this.pending.push(bytes);
    if (this.begin !== undefined) this.flushPending();
  }

  flushPending() {
    for (const b of this.pending.splice(0)) this.schedule(b);
    this.checkEnd();
  }

  schedule(bytes) {
    const all = new Uint8Array(this.rest.length + bytes.length);
    all.set(this.rest);
    all.set(bytes, this.rest.length);
    const frameBytes = 2 * this.channels;
    const usable = all.length - (all.length % frameBytes);
    this.rest = all.slice(usable);
    const frames = usable / frameBytes;
    if (!frames) return;
    const view = new DataView(all.buffer, all.byteOffset, usable);
    const buf = this.ctx.createBuffer(this.channels, frames, this.rate);
    for (let c = 0; c < this.channels; c++) {
      const data = buf.getChannelData(c);
      for (let i = 0; i < frames; i++) data[i] = view.getInt16((i * this.channels + c) * 2, true) / 32768;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(replies);
    if (this.started && this.at < this.ctx.currentTime) { // It ran out: a little is gathered first, so it doesn't stutter.
      this.before += this.at - this.begin;
      this.begin = this.at = this.ctx.currentTime + REFILL_S;
    }
    const when = Math.max(this.at, this.ctx.currentTime);
    src.start(when);
    this.at = when + buf.duration;
    this.sources.add(src);
    src.onended = () => {
      this.sources.delete(src);
      this.checkEnd();
    };
    if (!this.started) {
      this.started = true;
      setTimeout(() => !this.done && report(this.id, 'started'), Math.max(0, (when - this.ctx.currentTime) * 1000));
    }
  }

  end() {
    this.ended = true;
    this.checkEnd();
  }

  checkEnd() {
    if (this.ended && !this.pending.length && this.begin !== undefined && this.sources.size === 0) this.finish(this.started);
  }

  stop() {
    for (const s of this.sources) {
      try {
        s.stop();
      } catch {}
    }
    this.finish(false, 'stopped');
  }

  finish(played, why) {
    if (this.done) return;
    report(this.id, 'pos', this.playedMs(), false);
    this.done = true;
    clearInterval(this.timer);
    players.delete(this.id);
    report(this.id, 'ended', played, why || '');
  }
}

dd.on('play:start', (id, format) => {
  try {
    const p =
      format.type === 'mp3'
        ? new Mp3Player(id, format.warmMs)
        : new PcmPlayer(id, format.rate || 24000, format.channels || 1, format.warmMs);
    players.set(id, p);
  } catch (e) {
    report(id, 'ended', false, e.message);
  }
});
dd.on('play:chunk', (id, bytes) => {
  const p = players.get(id);
  if (p) p.add(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
});
dd.on('play:end', (id) => {
  const p = players.get(id);
  if (p) p.end();
});
dd.on('play:hold', (on) => {
  held = on;
  const ctx = output();
  if (on) ctx.suspend(); // Its clock stands still too, so a PcmPlayer goes on where it was.
  // The system's own voice reads on: it plays outside Chromium, so its echo isn't taken out of the microphone and would silence it.
  for (const p of players.values()) if (p instanceof Mp3Player) p.hold(on);
});
dd.on('play:softer', (on) => {
  volume = on ? SOFT : 1;
  if (replies) replies.gain.setTargetAtTime(volume, out.currentTime, 0.03); // Not at once: that clicks.
  for (const p of players.values()) if (p instanceof Mp3Player) p.audio.volume = volume;
});
dd.on('play:stop', (id) => {
  const p = players.get(id);
  if (p) p.stop();
});

// ------------------------------------------------------------------ the Mac's voice

dd.on('speak:start', (id, text, voiceName) => {
  const u = new SpeechSynthesisUtterance(text);
  const voices = speechSynthesis.getVoices();
  const voice = (voiceName && voices.find((v) => v.name === voiceName)) || voices.find((v) => v.default && v.lang.startsWith('en')) || voices.find((v) => v.lang.startsWith('en'));
  if (voice) u.voice = voice;
  let started = false;
  u.onstart = () => {
    started = true;
    report(id, 'started');
  };
  u.onboundary = (e) => report(id, 'range', e.charIndex);
  u.onend = () => report(id, 'ended', started, '');
  u.onerror = (e) => report(id, 'ended', false, e.error || 'speech failed');
  players.set(id, { stop: () => speechSynthesis.cancel() });
  speechSynthesis.speak(u);
});
dd.on('speak:stop', () => speechSynthesis.cancel());
speechSynthesis.getVoices(); // Loads the list, which is empty on first use.
dd.on('speak:voices', (id) => dd.send('speak:voices', id, speechSynthesis.getVoices().map((v) => ({ name: v.name, lang: v.lang }))));

// ------------------------------------------------------------------ sounds

dd.on('tone', (pcm, rate) => {
  const ctx = output();
  const samples = new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.byteLength / 2));
  const buf = ctx.createBuffer(1, samples.length, rate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < samples.length; i++) data[i] = samples[i] / 32768;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  src.start();
});

dd.send('audio:ready');
