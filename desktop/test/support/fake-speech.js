'use strict';
// A made-up live service that speaks Soniox's protocol: say() lets somebody say something, whose words
// come one by one and are then final, with a translation when one was asked for. Also what OpenRouter
// answers: a transcription, a chat completion (streamed or not), a decision.

const http = require('http');
const { WebSocketServer } = require('ws');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fakeSoniox() {
  const s = { ws: null, configs: [], bytes: 0, connections: 0, refuse: 0 };
  let open = [];
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1', verifyClient: (_i, done) => (s.refuse ? done(false, s.refuse, 'no') : done(true)) });
  const send = (tokens, more = {}) => s.ws && s.ws.readyState === 1 && s.ws.send(JSON.stringify({ tokens, final_audio_proc_ms: Math.floor(s.bytes / 32), ...more }));
  server.on('connection', (ws) => {
    Object.assign(s, { ws, bytes: 0, connections: s.connections + 1 });
    open = [];
    ws.on('message', (d, binary) => {
      if (binary && d.length) return void (s.bytes += d.length);
      const text = d.toString();
      if (!text) {
        send([...open.splice(0).map((t) => ({ ...t, is_final: true })), { text: '<end>', is_final: true }], { finished: true });
        return;
      }
      const m = JSON.parse(text);
      if (m.model) s.configs.push(m);
      if (m.type === 'finalize') send([...open.splice(0).map((t) => ({ ...t, is_final: true })), { text: '<fin>', is_final: true }]);
    });
  });
  await new Promise((r) => server.on('listening', r));
  s.url = `ws://127.0.0.1:${server.address().port}/`;
  /** Words come one by one; ends with a pause unless stay: then they are still open. */
  s.say = async (text, { voice = '1', lang = 'en', tr = '', trLang = 'de', ms = 60, stay = false } = {}) => {
    const words = text.match(/\S+\s*/g) || [];
    for (const w of words) {
      const at = Math.floor(s.bytes / 32);
      open.push({ text: w, language: lang, speaker: voice, start_ms: Math.max(0, at - ms), end_ms: at, is_final: false, translation_status: 'original' });
      send(open);
      await sleep(ms);
    }
    if (stay) return;
    const last = open.splice(0).map((t) => ({ ...t, is_final: true }));
    if (tr) last.push({ text: tr, language: trLang, speaker: voice, is_final: true, translation_status: 'translation' });
    send([...last, { text: '<end>', is_final: true }]);
    await sleep(30);
  };
  /** The same with its translation coming word by word behind it, as Soniox's does; back: now and then the last words are taken back for a moment. */
  s.both = async (text, tr, { voice = '1', lang = 'en', trLang = 'de', ms = 60, behind = 3, back = false } = {}) => {
    const words = text.match(/\S+\s*/g), theirs = tr.match(/\S+\s*/g), n = Math.max(words.length, theirs.length + behind);
    const token = (t, language, translation_status) => ({ text: t, language, speaker: voice, start_ms: -1, end_ms: -1, is_final: false, translation_status });
    const upTo = (i) => [...words.slice(0, i).map((w) => token(w, lang, 'original')), ...theirs.slice(0, Math.max(0, i - behind)).map((w) => token(w, trLang, 'translation'))];
    for (let i = 1; i <= n; i++) {
      send(upTo(i));
      await sleep(ms);
      if (back && i % 5 === 4) {
        send(upTo(i - 2));
        await sleep(ms);
      }
    }
    send([...upTo(n).map((t) => ({ ...t, is_final: true })), { text: '<end>', is_final: true }]);
    await sleep(30);
  };
  s.close = () => {
    for (const c of server.clients) c.terminate();
    server.close();
  };
  return s;
}

/** answers: { chat(body) → text, transcript(body) → text, decide(body) → { name: { choice, probabilities } } }. */
async function fakeOpenRouter(answers = {}) {
  const s = { asked: [], fail: 0 };
  const server = http.createServer(async (req, res) => {
    const parts = [];
    for await (const c of req) parts.push(c);
    const body = Buffer.concat(parts).toString('latin1');
    s.asked.push({ url: req.url, body });
    res.setHeader('content-type', 'application/json');
    if (s.fail) return void (res.writeHead(s.fail), res.end(JSON.stringify({ error: { code: s.fail, message: 'made to fail' } })));
    const json = (o) => res.end(JSON.stringify(o));
    if (/decisions/.test(req.url)) return json({ answers: answers.decide ? answers.decide(body) : {}, usage: { cost: 0.0001 } });
    if (/transcriptions/.test(req.url)) return json({ text: answers.transcript ? answers.transcript(body) : 'Written down afterwards.', usage: { cost: 0.0004 } });
    if (/generation/.test(req.url)) return json({ data: { total_cost: 0.0002, provider_name: 'made up' } });
    if (/\/(key|auth\/key|credits)$/.test(req.url)) return json({ data: { label: 'test', limit: null, usage: 0.1, total_credits: 5, total_usage: 1.2 } });
    if (/models/.test(req.url)) return json({ data: [{ id: 'anthropic/claude-sonnet-5.5', name: 'Anthropic: Claude Sonnet 5.5', pricing: { prompt: '0.000003', completion: '0.000015' }, architecture: { input_modalities: ['text'], output_modalities: ['text'] } }] });
    if (/speech/.test(req.url)) {
      res.setHeader('content-type', 'audio/pcm');
      return void res.end(Buffer.alloc(24000, 7));
    }
    const text = answers.chat ? await answers.chat(body) : 'ok';
    if (/"stream":\s*true/.test(body)) {
      res.setHeader('content-type', 'text/event-stream');
      for (const w of text.match(/\S+\s*/g) || []) {
        res.write('data: ' + JSON.stringify({ id: 'gen-1', choices: [{ delta: { content: w } }] }) + '\n\n');
        await sleep(15);
      }
      res.write('data: ' + JSON.stringify({ id: 'gen-1', choices: [{ delta: {}, finish_reason: 'stop' }], usage: { cost: 0.0011 } }) + '\n\n');
      return void res.end('data: [DONE]\n\n');
    }
    return json({ id: 'gen-1', choices: [{ message: { content: text } }], usage: { cost: 0.0011 } });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  s.url = `http://127.0.0.1:${server.address().port}/api/v1`;
  s.close = () => server.close();
  return s;
}

module.exports = { fakeSoniox, fakeOpenRouter };
