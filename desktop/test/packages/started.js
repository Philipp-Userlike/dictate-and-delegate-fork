'use strict';
// Run inside an installed app (DD_E2E): what it is, that its window draws and that the system's side
// answers. One JSON line, and a picture of the window where DD_PICTURE says.
const fs = require('fs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = async ({ ctx, main }) => {
  const { app, BrowserWindow } = require('electron');
  main.open();
  let win;
  for (let i = 0; i < 100 && !(win = BrowserWindow.getAllWindows().find((w) => w.isVisible())); i++) await sleep(100);
  if (!win) throw new Error('no window after 10 s');
  await sleep(2000);
  const picture = await win.webContents.capturePage();
  if (process.env.DD_PICTURE) fs.writeFileSync(process.env.DD_PICTURE, picture.toPNG());
  const bitmap = picture.toBitmap(), colours = new Set();
  for (let i = 0; i < bitmap.length; i += 4 * 97) colours.add(bitmap.readUInt32LE(i));
  if (colours.size < 5) throw new Error(`the window is empty (${colours.size} colours)`);
  const caps = ctx.platform.caps();
  console.log('STARTED ' + JSON.stringify({ version: app.getVersion(), packaged: app.isPackaged, exe: app.getPath('exe'), system: ctx.platform.system, sandbox: !app.commandLine.hasSwitch('no-sandbox'), update: caps.update, keys: caps.keys.how, caps: Object.keys(caps).filter((c) => !caps[c].ok) }));
};
