'use strict';
// Port of TalkAccess.java. What a recording's live text comes from: Soniox, ElevenLabs Scribe or MAI,
// with own keys or through the cloud, and the text models that translate beside it.
//
// ctx is what main/context.js builds; used here: prefs, vault, cloud (none counts as off), fetch.

const { tr } = require('./util');
const netLog = require('./net-log');
const openrouter = require('./openrouter');
const cloudLib = require('./cloud');
const { SONIOX, SCRIBE, MAI } = require('./live-speech');

/** The vault entry with the user's own Soniox key. */
const SONIOX_KEY = 'sonioxKey';
/** The vault entry with the user's own key for Vercel's AI Gateway, which MAI runs over. */
const VERCEL_KEY = 'vercelKey';
/** Setting: which live service; "" chooses by itself. */
const SERVICE = 'talkService',
  AUTO = '';

// The environment points tests at fakes; read anew each time, so a test can start its own.
const sonioxUrl = () => process.env.DD_SONIOX_URL || 'wss://stt-rt.soniox.com/transcribe-websocket';
const maiUrl = () => process.env.DD_MAI_URL || 'wss://ai-gateway.vercel.sh/v4/ai/transcription-model';
const scribeUrl = () => process.env.DD_SCRIBE_URL || 'wss://openrouter.ai/api/alpha/realtime';
const sonioxApi = () => process.env.DD_SONIOX_API || 'https://api.soniox.com';

const cloudOn = (ctx) => !!ctx.cloud && ctx.cloud.on();

function keyOf(ctx, name) {
  try {
    return String(ctx.vault.get(name) || '').trim();
  } catch (ex) {
    if (ctx.log) ctx.log(name + " can't be read: " + ex.message);
    return '';
  }
}

const sonioxKey = (ctx) => keyOf(ctx, SONIOX_KEY);
const vercelKey = (ctx) => keyOf(ctx, VERCEL_KEY);

/**
 * The one used now. By itself: Soniox in the cloud or with a key for it, else Scribe. MAI only when it
 * was chosen and with an own key; it doesn't tell languages, so translating needs another one.
 */
function which(ctx, translating) {
  const s = ctx.prefs.get(SERVICE, AUTO);
  if (s === MAI && !cloudOn(ctx)) {
    if (!translating) return MAI;
    return sonioxKey(ctx) ? SONIOX : SCRIBE;
  }
  if (s === SCRIBE) return SCRIBE;
  return s === SONIOX || cloudOn(ctx) || sonioxKey(ctx) ? SONIOX : SCRIBE;
}

const title = (service) => (service === MAI ? 'MAI' : service === SONIOX ? 'Soniox' : 'ElevenLabs Scribe');

/** Which one writes down now, and through what. */
function name(ctx, translating) {
  const s = which(ctx, translating);
  return title(s) + ' · ' + (cloudOn(ctx) ? tr('cloud') : s === MAI ? tr('your Vercel key') : tr('your key'));
}

/** Why nothing can listen, "" when something can. */
function missing(ctx) {
  if (cloudOn(ctx)) return ctx.cloud.signedIn() ? '' : cloudLib.words('signed_out');
  const s = which(ctx, false);
  if (s === MAI) return vercelKey(ctx) ? '' : tr('MAI is chosen, but there is no key for Vercel. Add it in Settings → Services and keys.');
  if (s === SONIOX) return sonioxKey(ctx) ? '' : tr('Soniox is chosen, but there is no key for it. Add it in Settings → Services and keys.');
  return openrouter.savedKey(ctx.vault) ? '' : tr('Add a key for OpenRouter or Soniox first, or use the cloud (Settings → Services and keys).');
}

/** Text models are there: translating, the built-in assistant, reading aloud. */
const text = (ctx) => openrouter.ready(ctx);

/**
 * SpeechLine's service. kind: what it's for in the cloud's usage list; speech(): made anew for each
 * connection, and says which service that one goes to; used(service, dollars): what it costs, told as
 * it goes.
 */
function service(ctx, kind, speech, used) {
  let now = null;
  return {
    speech: () => (now = speech()),
    used,
    url() {
      const s = now.service(),
        query = now.query();
      if (cloudOn(ctx)) return ctx.cloud.live(s === SONIOX ? 'soniox' : 'openrouter', kind, query).url;
      return s === SONIOX ? sonioxUrl() : (s === MAI ? maiUrl() : scribeUrl()) + query;
    },
    headers() {
      if (cloudOn(ctx)) return ctx.cloud.headers(kind);
      const s = now.service();
      return { Authorization: 'Bearer ' + String(ctx.vault.get(s === SONIOX ? SONIOX_KEY : s === MAI ? VERCEL_KEY : openrouter.KEY) || '').trim() };
    },
  };
}

/** TalkText's models, null without any. cost(dollars): told what each request cost, null when that wasn't said. */
function models(ctx, cost) {
  if (!text(ctx)) return null;
  const translate = openrouter.forKind(ctx, 'translate');
  return {
    async chat(body) {
      const r = await translate.once(body, 12_000);
      cost(openrouter.cost(r));
      return r;
    },
    pointless: (ex) => !!ex && (ex.keyRefused === true || (ex instanceof cloudLib.CloudError && ex.fatal)),
  };
}

/** Does Soniox take this key? Asked before it's saved. */
async function checkSoniox(key, options) {
  await ask('soniox key', 'Soniox', sonioxApi() + '/v1/models', key, options);
}

/** The credit left at Vercel in dollars; throws in words when it doesn't take this key or doesn't answer. */
async function vercelCredit(key, options) {
  const answer = await ask('vercel credit', 'Vercel', maiUrl().replace(/^ws/, 'http').replace(/(\/\/[^/]+)\/.*/, '$1') + '/v1/credits', key, options);
  let left = NaN;
  try {
    const { balance } = JSON.parse(answer);
    if (balance !== null && balance !== '') left = Number(balance);
  } catch {
    /* Said below. */
  }
  if (Number.isNaN(left)) throw new Error(tr("%1$s gave an answer the app doesn't understand.", 'Vercel'));
  return left;
}

async function ask(what, who, url, key, { fetch: f = globalThis.fetch } = {}) {
  let status, body;
  try {
    await netLog.request(what, 'GET', url, async (net) => {
      const r = await f(url, { headers: { Authorization: 'Bearer ' + key.trim() }, signal: AbortSignal.timeout(15_000) });
      net.status(r.status);
      status = r.status;
      body = await r.text();
    });
  } catch (ex) {
    throw new Error(tr("%1$s can't be reached. Check your internet connection, then try again.", who), { cause: ex });
  }
  if (status === 401 || status === 403) throw new Error(tr("This key isn't valid. Check that you copied all of it."));
  if (status >= 300) throw new Error(tr('%1$s answered with an error (HTTP %2$d). Try again in a moment.', who, status));
  return body;
}

module.exports = {
  SONIOX_KEY,
  VERCEL_KEY,
  SERVICE,
  AUTO,
  SONIOX,
  SCRIBE,
  MAI,
  sonioxKey,
  vercelKey,
  which,
  title,
  name,
  missing,
  text,
  service,
  models,
  checkSoniox,
  vercelCredit,
};
