'use strict';
// Shortcuts as people read them. Electron's names ("Control+Shift+Space") stay what is stored.

const MAC = { control: '⌃', ctrl: '⌃', alt: '⌥', option: '⌥', shift: '⇧', command: '⌘', cmd: '⌘', super: '⌘', meta: '⌘', commandorcontrol: '⌘', cmdorctrl: '⌘' };
const MAC_ORDER = ['⌃', '⌥', '⇧', '⌘'];
const PC = { control: 'Ctrl', ctrl: 'Ctrl', commandorcontrol: 'Ctrl', cmdorctrl: 'Ctrl', alt: 'Alt', option: 'Alt', shift: 'Shift', altgr: 'AltGr' };
const KEYS = { return: 'Enter', escape: 'Esc', plus: '+', up: '↑', down: '↓', left: '←', right: '→' };

function wordsOf(accelerator, platform = process.platform) {
  const parts = String(accelerator || '').split('+').filter(Boolean);
  if (!parts.length) return '';
  const key = parts.pop();
  const name = KEYS[key.toLowerCase()] || (key.length === 1 ? key.toUpperCase() : key);
  const mods = parts.map((p) => p.toLowerCase());
  if (platform === 'darwin') {
    const signs = [...new Set(mods.map((m) => MAC[m] || m))].sort((a, b) => MAC_ORDER.indexOf(a) - MAC_ORDER.indexOf(b));
    return signs.join('') + name;
  }
  const logo = platform === 'win32' ? 'Win' : 'Super';
  return [...new Set(mods.map((m) => PC[m] || logo)), name].join('+');
}

/** The modifiers, one name each: control, alt, shift, super. */
function modifiersOf(accelerator) {
  const same = { ctrl: 'control', commandorcontrol: 'control', cmdorctrl: 'control', option: 'alt', command: 'super', cmd: 'super', meta: 'super' };
  return new Set(String(accelerator || '').split('+').slice(0, -1).map((p) => same[p.toLowerCase()] || p.toLowerCase()));
}

/**
 * Why this can't be a global shortcut, in one sentence, or ''. A letter with only Shift (or
 * nothing) would be taken from everything you type; Alt with only Shift is refused by macOS 15.
 */
function problemOf(accelerator, platform = process.platform) {
  const mods = modifiersOf(accelerator);
  const key = String(accelerator || '').split('+').pop();
  const isFunctionKey = /^F\d{1,2}$/i.test(key);
  if (platform === 'darwin') {
    if (mods.has('alt') && [...mods].every((m) => m === 'alt' || m === 'shift')) return "macOS doesn't allow a shortcut with only ⌥ or ⌥⇧: add ⌃ or ⌘.";
    return '';
  }
  if (isFunctionKey) return '';
  if ([...mods].every((m) => m === 'shift')) return `${wordsOf(accelerator, platform)} is a key you type with: add Ctrl, Alt or ${platform === 'win32' ? 'the Windows key' : 'Super'}.`;
  return '';
}

module.exports = { wordsOf, modifiersOf, problemOf };
