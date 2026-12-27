'use strict';
// The first start: how the app reaches its services, the microphone, a first recording, the shortcut
// and Insert, an assistant. Every page but the needed ones can be skipped, and all are in Settings later.

/** The pages, by what was chosen on the first one. */
const setupPages = () => (S.cloud.on ? ['access1', 'cloud1', 'allow1', 'try1', 'over1', 'connect1'] : ['access1', 'key1', 'soniox1', 'allow1', 'try1', 'over1', 'connect1']);
const inSetup = (page) => page === 'welcome' || /1$/.test(page);

function nextSetupPage() {
  const all = setupPages(), i = all.indexOf(ui.page === 'cloud1' && !S.cloud.on ? 'access1' : ui.page);
  if (i >= 0 && i + 1 < all.length) open(all[i + 1]);
  else finishSetup();
}

async function finishSetup() {
  await api('setPref', 'onboarded', true).catch((e) => toast(e.message));
  go('home');
}

/** Progress dots for the setup page shown now, and an optional Skip. */
function steps(root, skippable) {
  const all = setupPages(), current = Math.max(0, all.indexOf(ui.page));
  add(root, h('div', { class: 'steps' }, all.map((_, i) => h('div', { class: 'dot' + (i < current ? ' done' : i === current ? ' now' : '') })), skippable ? btn('Skip', 'quiet skip', nextSetupPage) : null));
}

function continueButton(root, text = 'Continue') {
  add(root, [h('div', { class: 'grow' }), btn(text, 'primary', nextSetupPage, { block: true, tall: true })]);
}

function laterButton(root) {
  add(root, btn('Later', 'quiet', finishSetup, { block: true }));
}

function pageWelcome(root) {
  const built = S.assistants.find((a) => a.a === -1).robot;
  const line = (from, text, r) => h('div', { class: 'cv-line ' + from, style: r ? '--c:' + r.color : '' }, r ? h('span', { class: 'cv-face', svg: robot(r.image, 20) }) : null, h('div', { class: 'cv-col' }, h('div', { class: 'cv-bubble pre' }, text)));
  add(root, [
    h('div', { class: 'art', 'aria-hidden': 'true' },
      line('me', 'Dear Mr. Weber, uh, the tap in the kitchen, no actually the one in the bathroom, has been dripping since Monday. Make that a polite email.'),
      line('robot', 'Dear Mr. Weber,\n\nThe bathroom tap has been dripping since Monday. Could someone take a look at it?', built)),
    h('h1', { class: 'title big gap-24' }, 'Talk. It’s written down.'),
    p('In any app: start, talk, stop, and put the text where you type.', 'muted gap-12'),
    p('Or talk with an assistant: what you say goes to it, and its answer appears in the chat. Switch on a language, and what others say is translated.', 'muted gap-8'),
    h('div', { class: 'grow' }),
    btn('Get started', 'primary', () => open('access1'), { block: true, tall: true }),
    h('div', { class: 'center gap-12' }, btn('Load settings from another device', 'quiet', () => act(() => api('importSettings'), (r) => { if (r) { toast(r); render(); } }))),
  ]);
}

function pageAllow(root) {
  steps(root, false);
  heading(root, 'Microphone', fmt('And what leaves %1$s.', S.computer));
  add(root, [microphoneCard(), card('tint gap-12', S.facts.map((t, i) => p(t, 'body small' + (i ? ' gap-8' : '')))), h('div', { class: 'grow' })]);
  const ok = !['denied', 'restricted', 'not-determined'].includes(S.permissions.microphone);
  add(root, btn('Continue', 'primary', () => (ok ? nextSetupPage() : toast('Allow the microphone first')), { block: true, tall: true, attrs: { class: 'btn primary block tall' + (ok ? '' : ' off') } }));
}

/** The first recording. */
async function pageTry(root) {
  steps(root, true);
  const last = await api('history', '', 1), done = last.items.find((i) => i.type === 'note');
  const k = S.shortcuts.dictate;
  heading(root, 'Try it', done ? 'That’s it. It’s in the history on the left; you can copy it, change it, or go on talking.' : 'Click Start' + (k.accel && !k.problem ? ' or press ' + k.label : '') + ', say a sentence, then stop. The small window over your apps shows it.');
  add(root, h('div', { class: 'gap-24' }, btn(list.now ? 'Stop' : 'Start', 'primary' + (list.now ? ' recording' : ''), () => attempt(null, () => api(list.now ? 'stop' : 'start')), { block: true, tall: true })));
  if (done) {
    add(root, card('panel gap-16', p(done.text || 'Writing it down…', 'body')));
    continueButton(root);
  }
}

/** From any app: the shortcut, the small window, Insert. */
function pageOver(root) {
  steps(root, true);
  heading(root, 'Use it in any app', 'All of it is in Settings later.');
  add(root, [
    card('gap-16', strong('1 · Your shortcut'), p('Press it in any app to start, press it again to stop.', 'muted small gap-4'), S.caps.shortcut.ok ? null : [p(S.caps.shortcut.why, 'warn small gap-8'), commandLines()], h('div', { class: 'gap-12' }, recorder('dictate'))),
    card('gap-12', strong('2 · A small window over other apps'), p('While you record, it stays on top: stop there, then insert the text or give it to an assistant. It never takes the cursor away. Drag it anywhere.' + (S.caps.floatingWindow.ok ? '' : ' ' + S.caps.floatingWindow.why), 'muted small gap-4')),
    h('div', null, strong('3 · Insert where you type', 'gap-16'), insertCard()),
  ]);
  continueButton(root);
}
