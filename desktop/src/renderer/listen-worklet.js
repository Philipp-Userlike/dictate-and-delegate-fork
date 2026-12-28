// One recording's sound: the microphone (input 0) and what the computer plays (input 1) mixed into
// 20 ms frames of 16 kHz mono 16-bit PCM, as Android's ChatAudio does. Either can come and go while
// it runs; the frames go on without a gap, a source that isn't there is silence. With each frame
// goes who carried it. The context runs at 16 kHz.
//
// A Bluetooth headset's microphone gives exact zeros for about a second while it wakes up. Until it
// is awake, another microphone (input 2) stands in for it: from the message { standIn: true } on,
// until this says { awake: true }.
const FRAME = 320;
/** Samples (0.5 s) from the headset's first sound until it takes over: it starts with a click and a short silence. */
const SETTLE = 8000;
/** Samples (5 s). A headset silent for this long is muted, not waking up: it takes over anyway, so that the warning about silence appears. */
const WAKE = 80000;

class ListenFrames extends AudioWorkletProcessor {
  constructor() {
    super();
    this.standIn = false;
    this.port.onmessage = (e) => {
      this.standIn = e.data.standIn;
      this.waited = 0; // Samples since the headset's microphone opened.
      this.settled = 0; // Samples since its first sound.
    };
    this.next();
  }

  /** The headset's samples while another microphone stands in for it. */
  wake(mic) {
    this.waited += mic.length;
    if (this.settled || mic.some((v) => Math.abs(v) * 32768 >= 1)) this.settled += mic.length;
    if (this.settled < SETTLE && this.waited < WAKE) return;
    this.standIn = false;
    this.port.postMessage({ awake: true });
  }

  next() {
    this.frame = new Int16Array(FRAME);
    this.filled = 0;
    this.mic = 0; // Sums of the absolute 16-bit samples.
    this.computer = 0;
    this.heard = false; // A sample of the microphone that isn't exactly 0.
  }

  process(inputs) {
    const wanted = inputs[0] && inputs[0][0], computer = inputs[1] && inputs[1][0];
    if (this.standIn && wanted) this.wake(wanted);
    const mic = this.standIn ? inputs[2] && inputs[2][0] : wanted;
    const n = (mic || computer || { length: 128 }).length;
    for (let i = 0; i < n; i++) {
      const a = mic ? mic[i] * 32768 : 0, b = computer ? computer[i] * 32768 : 0;
      if (a !== 0) this.heard = true;
      this.mic += Math.abs(a);
      this.computer += Math.abs(b);
      this.frame[this.filled] = Math.max(-32768, Math.min(32767, Math.round(a + b)));
      if (++this.filled < FRAME) continue;
      // ChatAudio's rule: loud enough to be something, and louder than the microphone.
      const byComputer = this.computer > 150 * FRAME && this.computer > this.mic;
      this.port.postMessage({ pcm: this.frame.buffer, byComputer, silent: !this.heard }, [this.frame.buffer]);
      this.next();
    }
    return true;
  }
}

registerProcessor('listen-frames', ListenFrames);
