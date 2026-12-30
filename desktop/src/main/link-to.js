'use strict';
// What tells an assistant's service how the app is doing knows one link: telemetry that of the first
// assistant, Send everything that of the one you choose.

const assistants = require('../core/assistants');

function linkTo(ctx, a) {
  const lib = () => require('../core/link');
  return {
    configured: () => lib().ready(ctx(), a),
    accepts: (what) => lib().accepts(ctx(), a, what),
    /** The address behind the link; throws without one. */
    at: () => lib().need(ctx(), a).client.address.base,
    who: () => assistants.name(ctx(), a),
    send: ({ t, id, text, files, ...rest }) => {
      const link = lib().need(ctx(), a);
      return t === 'data' ? link.data(rest) : link.report(id, text, (files || []).map((f) => f.kept || f));
    },
    /** Everything goes up with the report; until then a file is only named. */
    upload: async (id, file) => ({ kept: file }),
  };
}

module.exports = { linkTo };
