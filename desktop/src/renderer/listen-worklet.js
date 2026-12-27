// One recording's sound: the microphone (input 0) and what the computer plays (input 1) mixed into
// 20 ms frames of 16 kHz mono 16-bit PCM, as Android's ChatAudio does. Either can come and go while
// it runs; the frames go on without a gap, a source that isn't there is silence. With each frame
// goes who carried it. The context runs at 16 kHz.
const FRAME = 320;

class ListenFrames extends AudioWorkletProcessor {
  constructor() {
    super();
    this.next();
  }

  next() {
    this.frame = new Int16Array(FRAME);
    this.filled = 0;
    this.mic = 0; // Sums of the absolute 16-bit samples.
    this.computer = 0;
    this.heard = false; // A sample of the microphone that isn't exactly 0.
  }

  process(inputs) {
    const mic = inputs[0] && inputs[0][0], computer = inputs[1] && inputs[1][0];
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
