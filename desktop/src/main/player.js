'use strict';
// Reading aloud, on this computer: what core/voice.js asks of a player, on top of the audio window.

const path = require('path');

/** The voice's player on top of the audio window (what voice.js asks of a player). */
function makePlayer(audio, prefs, systemVoice = () => prefs.get('macVoice', '')) {
  return {
    stream(vs, { onStarted, onEnded }) {
      let format;
      if (vs.encoding === 'pcm') format = { type: 'pcm', rate: vs.rate(), channels: vs.channels() };
      else if (vs.encoding === 'mp3' || /mpeg|mp3/i.test(vs.mime || '')) format = { type: 'mp3' };
      else format = { type: 'mp3' };
      let stopData = null;
      const handle = audio.play(format, {
        onStarted: () => onStarted && onStarted(vs.audioMs ? vs.audioMs() : 0),
        onEnded: (played) => {
          if (stopData) stopData();
          onEnded && onEnded(!!played && !vs.failed());
        },
      });
      const isWav = vs.encoding === 'file' && /wav/i.test(vs.mime || '');
      if (vs.encoding === 'file') {
        // A whole file of another type: played once it's all there.
        vs.whenDone((s) => {
          let bytes = s.data();
          if (isWav && bytes.length > 44) bytes = bytes.subarray(44);
          if (!s.failed()) handle.push(bytes);
          handle.end();
        });
      } else {
        const first = vs.data();
        if (first.length) handle.push(first);
        stopData = vs.onData((chunk) => handle.push(chunk));
        vs.whenDone(() => {
          if (stopData) stopData();
          stopData = null;
          handle.end();
        });
      }
      return { stop: () => handle.stop(), playedMs: () => handle.playedMs(), playing: () => handle.playing() };
    },

    speak(text, callbacks) {
      if (process.platform === 'darwin') return sayThrough(audio, text, systemVoice(), callbacks);
      const { onStarted, onRange, onEnded, onError } = callbacks;
      const h = audio.speak(
        text,
        {
          onStarted,
          onRange,
          onEnded: (played, why) => {
            if (!played && why && why !== 'stopped' && why !== 'interrupted' && why !== 'canceled' && onError) onError(why);
            else onEnded && onEnded(!!played);
          },
        },
        systemVoice(),
      );
      return { stop: () => h.stop(), playing: () => h.playing() };
    },

    warm(ms) {
      return new Promise((resolve) => {
        const h = audio.play({ type: 'pcm', rate: 16000, channels: 1 }, { onEnded: () => resolve() });
        h.push(Buffer.alloc(Math.round((16000 * 2 * ms) / 1000)));
        h.end();
        setTimeout(resolve, ms + 1500); // Never wait on a stuck output.
      });
    },

    hold: (on) => audio.hold(on),
    softer: (on) => audio.softer(on),
    speechPauses: process.platform === 'darwin', // sayThrough plays it like the other voices.
    open: () => audio.openCall(),
    close: () => audio.closeCall(),
  };
}

/**
 * The Mac's voice for a reply: macOS's `say` renders it to audio, which plays in the audio window
 * like the other voices, so the call's echo cancelling hears it and talking over it works (Web
 * speechSynthesis would play it outside Chromium, where its echo would count as your speech).
 * How far you heard follows the playback position.
 */
function sayThrough(audio, text, voiceName, { onStarted, onRange, onEnded, onError }) {
  const fs = require('fs');
  const os = require('os');
  const { execFile } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-say-'));
  const input = path.join(dir, 'reply.txt');
  const output = path.join(dir, 'reply.wav');
  fs.writeFileSync(input, text);
  let handle = null, stopped = false, timer = null, ended = false;
  const cleanup = () => fs.rm(dir, { recursive: true, force: true }, () => {});
  const finish = (played, why) => {
    if (ended) return;
    ended = true;
    clearInterval(timer);
    cleanup();
    if (!played && why && onError) onError(why);
    else onEnded && onEnded(!!played);
  };
  const render = (withVoice) =>
    execFile('/usr/bin/say', [...(withVoice ? ['-v', withVoice] : []), '--data-format=LEI16@22050', '-o', output, '-f', input], { timeout: 30_000 }, (err) => {
      if (stopped) return finish(false);
      if (err && withVoice) return render(''); // A voice macOS doesn't have: its default one.
      if (err) return finish(false, err.message);
      let pcm, rate = 22050;
      try {
        ({ pcm, rate } = wavData(fs.readFileSync(output)));
      } catch (e) {
        return finish(false, e.message);
      }
      const durationMs = (pcm.length / 2 / rate) * 1000;
      handle = audio.play(
        { type: 'pcm', rate, channels: 1 },
        {
          onStarted: () => {
            onStarted && onStarted();
            timer = setInterval(() => onRange && onRange(Math.min(text.length, Math.floor((text.length * handle.playedMs()) / durationMs))), 100);
          },
          onEnded: (played) => finish(played),
        },
      );
      handle.push(pcm);
      handle.end();
    });
  render(voiceName);
  return {
    stop: () => {
      stopped = true;
      if (handle) handle.stop();
    },
    playing: () => !!handle && handle.playing(),
  };
}

/** The samples of a WAV file (16-bit), and their rate. */
function wavData(buf) {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('not a WAV file');
  let rate = 22050;
  for (let at = 12; at + 8 <= buf.length; ) {
    const id = buf.toString('ascii', at, at + 4);
    const size = buf.readUInt32LE(at + 4);
    if (id === 'fmt ') rate = buf.readUInt32LE(at + 12);
    if (id === 'data') return { pcm: buf.subarray(at + 8, Math.min(buf.length, at + 8 + size)), rate };
    at += 8 + size + (size % 2);
  }
  throw new Error('no audio in the WAV file');
}

module.exports = { makePlayer, wavData };
