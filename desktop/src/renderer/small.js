'use strict';
// The small window over other apps. It never has the keyboard: the cursor stays in the app you're in.
// Between its buttons it can be dragged anywhere; unfolded, the lower edge changes its height.

const box = document.getElementById('box');
const act = (name, arg, more) => dd.invoke('small:act', name, arg, more);
const view = new ChatView({ act, over: true });
const line = h('button', { type: 'button', class: 'line hidden' });
const attach = h('button', { type: 'button', 'data-act': 'attach', title: 'Attach something' }, pic('clip', 16), h('span', null, 'Attach'));
const grip = h('div', { class: 'grip', title: 'Drag to change the height' });
const open = h('button', { type: 'button', title: 'Open it in the app' }, pic('open', 16), h('span', null, 'Open'));
const bottom = h('div', { class: 'bottom hidden' }, attach, grip, open);
box.append(view.row, line, view.tabs, view.picker, view.sheet, bottom);

let said = null;
line.addEventListener('click', () => said && said.act && act(said.act, said.arg));
attach.addEventListener('click', () => act('attach'));
open.addEventListener('click', () => act('open'));

dd.on('small', (s) => {
  if (!s) return;
  view.update(s);
  said = s.line;
  line.classList.toggle('hidden', !s.line);
  if (s.line) {
    const fixed = ['muted', 'bad'].includes(s.line.color);
    line.className = 'line ' + (fixed ? s.line.color : '') + (s.line.act ? ' tap' : '') + (s.line.end ? ' end' : '');
    line.style.color = fixed ? '' : s.line.color || '';
    // The end of it is what counts while you talk (direction: rtl cuts the beginning off); the mark keeps its order.
    line.textContent = s.line.end ? '\u200e' + s.line.text : s.line.text;
    line.title = s.line.text;
  }
  bottom.classList.toggle('hidden', !s.expanded);
});

// ---------------------------------------------------------------- moving it, by hand: a frameless window
// that never takes the focus gets no title bar drag on every system.
let from = null;
document.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  dd.send('small:touch');
  if (e.target === grip) from = { grip: true, y: e.screenY };
  else if (e.target.closest('button, a, .cv-body') || document.body.classList.contains('native-drag')) return;
  else from = { x: e.screenX, y: e.screenY };
  document.body.setPointerCapture(e.pointerId);
  dd.send('small:drag', 'start', from.grip ? 'height' : 'move');
});
document.addEventListener('pointermove', (e) => {
  if (!from) return;
  dd.send('small:drag', 'move', from.grip ? 'height' : 'move', from.grip ? 0 : e.screenX - from.x, e.screenY - from.y);
});
for (const end of ['pointerup', 'pointercancel'])
  document.addEventListener(end, () => {
    if (from) dd.send('small:drag', 'end');
    from = null;
  });
document.addEventListener('pointerenter', () => dd.send('small:touch'));
document.addEventListener('wheel', () => dd.send('small:touch'), { passive: true });
dd.on('small:look', (look) => {
  document.body.classList.toggle('square', !!look.square);
  // Wayland moves a window only itself.
  document.body.classList.toggle('native-drag', !!look.nativeDrag);
});
dd.send('small:ready');
