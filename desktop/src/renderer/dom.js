'use strict';
// Small helpers every window uses. `dd` is the bridge the preload exposes.

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props)
    for (const [k, v] of Object.entries(props)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'svg') el.innerHTML = v; // Only ever the app's own drawings (core/icons.js).
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'style') el.style.cssText = v; // CSSOM, which the CSP allows (a style attribute it doesn't).
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else if (k === 'disabled') el.disabled = !!v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  add(el, kids);
  return el;
}

function add(el, kids) {
  for (const k of (Array.isArray(kids) ? kids : [kids]).flat(Infinity)) {
    if (k === null || k === undefined || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return el;
}

const pic = (name, size = 20) => h('span', { class: 'pic', svg: icon(name, size), 'aria-hidden': 'true' });

/** "%1$s" and "%s" in a text, as the Android texts write them. */
function fmt(text, ...args) {
  let i = 0;
  return text.replace(/%(?:(\d+)\$)?([sd])/g, (m, n) => String(args[n ? Number(n) - 1 : i++]));
}
