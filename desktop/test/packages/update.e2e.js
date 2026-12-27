'use strict';
// A real update of the installed app: DD_TO is the version it is to become, from the releases at
// DD_GITHUB_API; DD_BACK=1 goes back instead. Quits as the app does; the version that starts again
// comes here too (where its start hands on the environment) and says so in DD_STATE.
const fs = require('fs');
const { app } = require('electron');

module.exports = async function update(dd) {
  const u = typeof dd.updater === 'function' ? dd.updater() : dd.updater, to = process.env.DD_TO; // 1.2.0 had a function.
  const say = (o) => fs.appendFileSync(process.env.DD_STATE, JSON.stringify({ at: app.getVersion(), ...o }) + '\n');
  if (app.getVersion() === to) {
    if (u.arrived) u.arrived();
    return say({ arrived: true, error: u.state().error, previous: u.state().previous });
  }
  if (fs.existsSync(process.env.DD_STATE) && fs.readFileSync(process.env.DD_STATE, 'utf8').includes('"going"')) {
    if (u.arrived) u.arrived();
    return say({ arrived: false, error: u.state().error });
  }
  if (process.env.DD_BACK) {
    say({ going: to, previous: u.state().previous });
    await u.goBack();
  } else {
    const s = await u.check({ manual: true });
    if (!s.available || s.available.version !== to) throw new Error(`${to} isn't offered: ${JSON.stringify(s)}`);
    say({ going: to });
    await u.install();
  }
  await new Promise((r) => setTimeout(r, 20_000)); // It quits by itself before that.
  throw new Error('it did not quit');
};
