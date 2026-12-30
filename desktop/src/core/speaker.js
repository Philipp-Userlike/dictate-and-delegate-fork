'use strict';
// Port of Speaker.java. Reads an assistant's answers aloud, one piece at a time; the next ones are
// fetched meanwhile, so they follow without a pause. A voice that doesn't answer is said, and the
// computer's own voice reads instead, where it has one.

const { Voice, choice: choiceOf, DEFAULT, SYSTEM } = require('./voice');
const markdown = require('./markdown');
const sendWord = require('./send-word');

/** Until a voice is chosen: the calls' own speaks English only. */
const MANY_LANGUAGES = 'fish-drama';
/** So many are fetched ahead at the same time. */
const AHEAD = 2;

/** The chosen voice; until then one that speaks your language (mine: its code). */
const choice = (prefs, mine) => choiceOf(prefs.get(sendWord.VOICE, mine === 'en' ? DEFAULT.id : MANY_LANGUAGES));

/** One reading. It ends once, whoever ends it first; heard: characters, -1 all. */
class Job {
  constructor(text, ended) {
    this.text = text;
    this.ended = ended;
    this.over = false;
    this.stopped = new AbortController();
  }

  end(heard) {
    if (this.over) return;
    this.over = true;
    this.stopped.abort();
    this.ended(heard);
  }
}

class Speaker {
  /**
   * player: what plays (main/player.js). log(line).
   * trouble(code): what's wrong with reading aloud: "" fine, "device" (the computer's own voice reads), "none" (nothing can).
   * paid: told of everything that was asked of OpenRouter, also what isn't played in the end, as it may
   * be billed: read(choice, characters, generation), and givenUp(choice, generation) for a request given
   * up before its sound was used (the second of two, one that took too long, or you went on).
   */
  constructor({ ctx, player, log = () => {}, trouble = () => {}, paid = { read() {}, givenUp() {} } }) {
    Object.assign(this, { ctx, log, trouble, paid });
    this.voice = new Voice({ vault: ctx.vault, player, fetch: ctx.fetch, log, givenUp: (by, generation) => paid.givenUp(by, generation) });
    this.voice.systemStatus = (s) => log("voice: the computer's own: " + s);
    this.voice.warm();
    this.voice.openCall();
    /** What is fetched before its turn, by its text: { stopped, started, done }. */
    this.next = new Map();
    this.now = null;
    this.closed = false;
  }

  by() {
    return choice(this.ctx.prefs, this.ctx.hub ? this.ctx.hub.mine() : 'en');
  }

  /** ended(heard): characters heard, -1 all. */
  read(text, ended) {
    const job = new Job(text, ended);
    if (this.closed) return void setImmediate(() => job.end(0));
    this.now = job;
    this.fetch(job).catch((ex) => {
      this.log('voice: ' + (ex.stack || ex));
      this.trouble('none');
      job.end(0);
    });
  }

  /** These come after the one being read: their sound is fetched now, and nothing else is kept. */
  soon(texts) {
    for (const [text, n] of [...this.next])
      if (!texts.includes(text)) {
        this.next.delete(text);
        n.stopped.abort();
        if (n.done) n.done.then(Voice.drop, () => {});
      }
    if (this.closed) return;
    for (const text of texts) if (!this.next.has(text)) this.next.set(text, { stopped: new AbortController(), done: null, ended: false });
    this.ahead();
  }

  ahead() {
    for (const [text, n] of this.next) {
      if ([...this.next.values()].filter((x) => x.done && !x.ended).length >= AHEAD) return;
      if (n.done) continue;
      n.done = this.prepare(text, n.stopped.signal).finally(() => {
        n.ended = true;
        this.ahead();
      });
      n.done.catch(() => {}); // Asked anew when it's its turn.
    }
  }

  async prepare(text, signal) {
    const by = this.by(),
      spoken = markdown.plain(text);
    const p = await this.voice.prepare(by, spoken, this.voice.systemUnavailable ? 30_000 : sendWord.voiceWaitMs(this.ctx.prefs), signal);
    if (p.ready()) this.paid.read(by, spoken.length, p.generation);
    return p;
  }

  async prepared(job) {
    const n = this.next.get(job.text);
    this.next.delete(job.text);
    if (n && n.done) {
      const drop = () => n.stopped.abort();
      job.stopped.signal.addEventListener('abort', drop, { once: true });
      const p = await n.done.catch(() => null);
      if ((p && p.ready()) || job.over) return p;
    }
    return this.prepare(job.text, job.stopped.signal);
  }

  async fetch(job) {
    const spoken = markdown.plain(job.text);
    if (!spoken) return job.end(-1); // Only a line across, say.
    const p = await this.prepared(job),
      model = !!p && p.ready();
    if (job.over) return Voice.drop(p);
    if (!model) this.log('voice: failed: ' + p.fallback);
    return this.voice.play(p, spoken, {
      started: () => job.over || this.trouble(model || this.by() === SYSTEM ? '' : 'device'),
      ended: (played) => {
        if (!played && !job.over) this.trouble('none');
        job.end(played ? -1 : this.heard(job.text, spoken));
      },
    });
  }

  /** How far the text was heard: its signs aren't read, so it's a little further than what was. */
  heard(text, spoken) {
    const n = this.voice.heardChars();
    if (n <= 0 || spoken.length >= text.length) return n;
    // Up to the word it was cut at, where that can be found in it.
    const before = spoken.slice(0, n),
      word = before.slice(Math.max(0, Math.min(before.length, before.lastIndexOf(' ') - 12))),
      at = word.length < 4 ? -1 : text.indexOf(word, Math.max(0, before.length - word.length));
    return Math.min(text.length, at >= 0 ? at + word.length : Math.floor((n * text.length) / spoken.length));
  }

  stop() {
    this.soon([]);
    const job = this.now;
    this.now = null;
    if (!job) return;
    job.end(this.voice.playing() ? this.heard(job.text, markdown.plain(job.text)) : 0);
    this.voice.stop();
  }

  pause() {
    return this.voice.pause();
  }

  resume() {
    this.voice.resume();
  }

  softer(on) {
    this.voice.softer(on);
  }

  close() {
    this.closed = true;
    this.stop();
    this.voice.shutdown();
  }
}

module.exports = { Speaker, choice, MANY_LANGUAGES };
