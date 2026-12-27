'use strict';
// The left side: the button that starts a recording, what the month cost, the search and your
// recordings. It stays while the right side changes.

const startEl = document.getElementById('start');
const startHint = document.getElementById('start-hint');
const monthEl = document.getElementById('month');
const searchEl = document.getElementById('search');
const searchBox = document.getElementById('search-box');
const historyEl = document.getElementById('history');

const list = { query: '', limit: 200, total: 0, items: [], openCalls: new Set(), token: 0, now: null };

/** The button as it is right now. now: { id, ms, kind, stopped } or null. */
function drawStart(now) {
  const was = list.now;
  list.now = now;
  if (!now) {
    if (was || !startEl.firstChild) startEl.replaceChildren(pic('mic', 20), h('span', null, 'Start'));
    startEl.className = 'start';
    startEl.title = 'Start a recording';
  } else {
    if (!was || !startEl.querySelector('.t')) startEl.replaceChildren(h('i', { class: 'cv-dot' }), h('span', { class: 't' }), h('span', { class: 'k' }));
    startEl.className = 'start on';
    startEl.querySelector('.t').textContent = now.clock;
    startEl.querySelector('.k').textContent = now.stopped ? 'Finishing…' : now.kind;
    startEl.title = 'Open it';
  }
  if (!S) return;
  const k = S.shortcuts.dictate;
  startHint.replaceChildren();
  if (k.accel && !k.problem) add(startHint, now ? [h('kbd', null, k.label), ' stops it, in any app'] : [h('kbd', null, k.label), ' in any app']);
  else if (k.problem) startHint.append(h('button', { type: 'button', class: 'warnlink', onclick: () => go('start') }, 'The shortcut doesn’t work: see why'));
}

startEl.addEventListener('click', () => {
  if (list.now) return showChat(list.now.id);
  return attempt(null, () => api('start'));
});

function drawMonth(m) {
  monthEl.classList.toggle('hidden', !m);
  if (!m) return;
  monthEl.replaceChildren(
    h('span', { class: 'm-line' }, h('span', { class: 'm-what' }, 'This month'), h('b', null, m.paid || '–')),
    bars(m),
  );
  monthEl.title = m.wrong || 'What it went to';
}

/** The last 14 days, today at the right. */
function bars(m) {
  const most = Math.max(...m.bars.map((b) => b.value + (b.credit || 0)), 0);
  return h('span', { class: 'bars', 'aria-hidden': 'true' }, m.bars.map((b, i) => {
    const share = (v) => (most ? Math.max(v > 0 ? 6 : 0, Math.round((v / most) * 100)) : 0) + '%';
    return h('span', { class: i === m.bars.length - 1 ? 'today' : '', title: b.title }, b.credit ? h('i', { class: 'credit', style: 'height:' + share(b.credit) }) : null, h('i', { style: 'height:' + (b.value ? share(b.value) : '3px') }));
  }));
}

monthEl.addEventListener('click', () => go(S && S.cloud && S.cloud.on ? 'cloud' : 'usage'));

let searching = null;
searchEl.addEventListener('input', () => {
  list.query = searchEl.value;
  list.limit = 200;
  clearTimeout(searching);
  searching = setTimeout(loadHistory, 120);
});
searchEl.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && searchEl.value) {
    e.stopPropagation();
    searchEl.value = list.query = '';
    loadHistory();
  }
  if (e.key === 'ArrowDown' || e.key === 'Enter') {
    e.preventDefault();
    move(1, true);
  }
});

async function loadHistory() {
  const token = ++list.token;
  let r;
  try {
    r = await api('history', list.query, list.limit);
  } catch (e) {
    if (token === list.token) historyEl.replaceChildren(p('Your history couldn’t be read: ' + e.message, 'warn small pad'));
    return;
  }
  if (token !== list.token) return;
  list.items = r.items;
  list.total = r.total;
  searchBox.classList.toggle('hidden', !r.total && !list.query);
  drawHistory(r);
  drawMonth(r.total ? r.month : null);
}

/** A burst of changes (words coming in, an import) draws it once. */
let loading = null;
function historySoon() {
  if (loading) return;
  loading = setTimeout(() => {
    loading = null;
    loadHistory();
  }, 250);
}

function drawHistory(r = null) {
  if (r) list.last = r;
  const known = list.last;
  if (!known) return;
  const top = historyEl.scrollTop, out = [];
  if (!list.items.length) out.push(p(list.query ? 'Nothing matches.' : 'Nothing recorded yet.', 'muted small pad'));
  let day = '';
  for (const i of list.items) {
    const d = dayLabel(i.at);
    if (d !== day) out.push(h('div', { class: 'day' }, (day = d)));
    out.push(i.type === 'call' ? callRow(i) : noteRow(i));
    if (i.type === 'call' && list.openCalls.has(i.id)) for (const t of i.turns) out.push(noteRow(t, true));
  }
  if (known.more) out.push(h('button', { type: 'button', class: 'more', onclick: () => {
    list.limit += 400;
    loadHistory();
  } }, fmt('Show older ones (%1$s more)', known.more)));
  historyEl.replaceChildren(...out);
  historyEl.scrollTop = top;
}

/** What it cost; what came out of the credit at Vercel stands behind a yellow dot. */
function costMark(cost) {
  if (!cost || (!cost.paid && !cost.credit)) return null;
  return h('span', { class: 'n-cost' }, cost.paid || null, cost.credit ? h('span', { class: 'n-credit', title: 'From your credit at Vercel' }, cost.credit) : null);
}

function noteRow(n, turn = false) {
  const on = ui.page === 'chat' && ui.params.id === n.id;
  return h('div', { class: 'note' + (on ? ' on' : '') + (turn ? ' turn' : ''), role: 'option', 'aria-selected': String(on), 'data-id': n.id, onclick: () => showChat(n.id) },
    h('div', { class: 'n-words' },
      h('div', { class: 'n-text' }, n.text || 'No text yet'),
      h('div', { class: 'n-under' }, h('span', null, n.under), costMark(n.cost)),
      n.state ? h('div', { class: 'n-state' + (n.bad ? ' bad' : '') }, n.state) : null),
    n.robots.length || n.fresh ? h('div', { class: 'n-robots' }, n.robots.map((r) => h('span', { class: 'n-robot', title: r.name, style: '--c:' + r.color, svg: robot(r.image, 19) })), n.fresh ? h('i', { class: 'cv-new', title: 'New answer' }) : null) : null);
}

/** A call from before the recordings were chats: a recording per message, opened to show them. */
function callRow(c) {
  const open_ = list.openCalls.has(c.id);
  return h('div', { class: 'note', role: 'option', onclick: () => {
    if (!list.openCalls.delete(c.id)) list.openCalls.add(c.id);
    drawHistory();
  } }, h('div', { class: 'n-words' }, h('div', { class: 'n-text' }, (open_ ? '▾ ' : '▸ ') + c.title), h('div', { class: 'n-under' }, h('span', null, c.under), costMark(c.cost))));
}

/** To the next (1) or the one before (-1) in the list. */
function move(by, first = false) {
  const rows = [...historyEl.querySelectorAll('.note[data-id]')];
  if (!rows.length) return;
  const at = rows.findIndex((r) => r.classList.contains('on'));
  const to = rows[first && at < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, at + by))];
  showChat(to.dataset.id);
  to.scrollIntoView({ block: 'nearest' });
  historyEl.focus();
}

historyEl.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    move(e.key === 'ArrowDown' ? 1 : -1);
  }
  if ((e.key === 'Delete' || (e.key === 'Backspace' && e.metaKey)) && ui.page === 'chat') deleteChat();
});
