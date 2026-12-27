'use strict';
// The icon beside the clock (in the menu bar on a Mac): that it records, starting and stopping, and
// the way back to the window.

const path = require('path');
const { tr } = require('../core/util');

const MAC = process.platform === 'darwin';
const icon = (on) => (MAC ? (on ? 'trayRecording.png' : 'trayTemplate.png') : on ? 'tray-on.png' : 'tray.png');

function createTray({ ctx, icons, live, toggle, open, quit }) {
  let is = null, shown = null;
  const shortcut = () => ctx.platform.shortcuts.readable(ctx.prefs.get('hotkey', ctx.platform.shortcuts.defaults.dictate));
  const menu = (on) => [
    { label: (on ? tr('Stop') : tr('Start')) + (shortcut() ? '   ' + shortcut() : ''), click: toggle },
    { label: tr('Open %1$s', ctx.flavor.name), click: () => open() },
    { type: 'separator' },
    { label: tr('Quit'), click: quit },
  ];
  /** Drawn again when it starts or stops. */
  function update(force = false) {
    const on = live();
    if (!force && shown === on) return;
    shown = on;
    if (!is) {
      is = ctx.platform.tray({ icon: path.join(icons, icon(false)), tip: ctx.flavor.name, menu: menu(on), onClick: MAC ? undefined : () => open() });
      if (!is.ok) ctx.log('tray: ' + is.why);
      if (!on) return;
    }
    if (!is.tray) return;
    const { Menu, nativeImage } = require('electron');
    is.tray.setContextMenu(Menu.buildFromTemplate(menu(on)));
    is.tray.setToolTip(on ? tr('%1$s is recording', ctx.flavor.name) : ctx.flavor.name);
    const image = nativeImage.createFromPath(path.join(icons, icon(on)));
    if (MAC) image.setTemplateImage(!on);
    if (!image.isEmpty()) is.tray.setImage(image);
  }
  update(true);
  return { update, there: () => !!(is && is.ok) };
}

module.exports = { createTray };
