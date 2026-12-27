'use strict';
// The clipboard lent for a paste: the text on it, what was there kept, and put back a while after the
// keys were pressed, unless something else was copied meanwhile. A program under load reads the
// clipboard late (Firefox on a slow machine took more than a second, and pasted what had just been put
// back), so it stays lent for some seconds, and nobody waits for that. Another paste meanwhile keeps
// what was there first.

const { sleep } = require('../core/util');

const LENT_MS = 4000;
/** A program that hangs gets this many of them. */
const BUSY_ROUNDS = 15;
/** The program in front gets this long to read one text before the next one replaces it. */
const APART_MS = 1000;

class Lent {
  /**
   * board: { take(say) → what is there, or null if it can't be read; put(text) → a mark;
   * ours(mark) → is it still what put() left there; back(what was there, say, mark);
   * busy(), if the system can tell: does the program that was pasted into not answer? }, all may be async.
   */
  constructor(board, { log = () => {}, ms = LENT_MS } = {}) {
    Object.assign(this, { board, log, ms, out: null, timer: null, last: Promise.resolve() });
  }

  async lend(text, say = this.log) {
    await this.last;
    clearTimeout(this.timer);
    let saved = this.out && (await this.board.ours(this.out.mark)) ? this.out.saved : undefined;
    if (saved === undefined)
      try {
        saved = await this.board.take(say);
      } catch (e) {
        say(`insert: couldn't read the clipboard (${e.message}); it won't be put back`);
        saved = null;
      }
    this.out = { saved, mark: null, say };
    this.out.mark = await this.board.put(text);
  }

  /** The keys are pressed: it goes back in a while, or once a program that hangs has had its while. */
  pressed() {
    this.last = sleep(APART_MS);
    this.wait(BUSY_ROUNDS);
  }

  wait(rounds) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => (rounds && this.board.busy && this.board.busy() ? this.wait(rounds - 1) : this.back()), this.ms);
  }

  /** What is on the clipboard now is to stay there. */
  keep() {
    clearTimeout(this.timer);
    this.out = null;
  }

  async back() {
    const out = this.out;
    this.keep();
    if (!out || !out.saved) return;
    try {
      if (await this.board.ours(out.mark)) await this.board.back(out.saved, out.say, out.mark);
      else out.say('insert: the clipboard changed meanwhile; left as it is');
    } catch (e) {
      out.say(`insert: couldn't put the clipboard back (${e.message})`);
    }
  }
}

module.exports = { Lent, LENT_MS };
