'use strict';
// What went wrong while you weren't looking, as a notification of the system: one per recording, until
// it's settled; a click opens it. Where the system shows none, the app's window says it.

const { Notification } = require('electron');

class Problems {
  /** open(page): shows it in the app's window; quiet(): a click on a notification isn't one on the Dock. */
  constructor({ log, open, quiet = () => {}, toast = () => {} }) {
    Object.assign(this, { log, open, quiet, toast, shown: new Map() });
  }

  /** id: the recording, or what else it's about ("" nothing); page: where a click leads when that isn't the recording. */
  tell({ id = '', title, text, page = '' }) {
    this.log(`problem: ${title}: ${text}`);
    this.toast(title + ': ' + text);
    try {
      if (!Notification.isSupported()) return;
      this.settled(id);
      const n = new Notification({ title, body: text });
      n.on('click', () => {
        this.quiet();
        this.open(page || (/^[0-9a-f-]{36}$/i.test(id) ? 'chat:' + id : 'home'));
      });
      n.on('failed', (_e, why) => this.log('notification: ' + why));
      n.show();
      // Kept, or it is collected and its click goes nowhere.
      this.shown.set(id || Symbol(title), n);
      if (this.shown.size > 30) this.shown.delete(this.shown.keys().next().value);
    } catch (e) {
      this.log('notification: ' + e.message);
    }
  }

  settled(id) {
    const n = id && this.shown.get(id);
    if (!n) return;
    this.shown.delete(id);
    try {
      n.close();
    } catch {
      /* Gone already. */
    }
  }
}

module.exports = { Problems };
