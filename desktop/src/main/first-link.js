'use strict';
// What tells an assistant's service how the app is doing (telemetry, Send everything) goes to the
// first one: these know one link, as before there were two.

const assistants = require('../core/assistants');

function firstLink(ctx) {
  const lib = () => require('../core/link');
  return {
    configured: () => lib().ready(ctx(), 0),
    accepts: (what) => lib().accepts(ctx(), 0, what),
    who: () => assistants.name(ctx(), 0),
    send: ({ t, id, text, files, ...rest }) => {
      const link = lib().need(ctx(), 0);
      return t === 'data' ? link.data(rest) : link.report(id, text, (files || []).map((f) => f.kept || f));
    },
    /** Everything goes up with the report; until then a file is only named. */
    upload: async (id, file) => ({ kept: file }),
  };
}

module.exports = { firstLink };
