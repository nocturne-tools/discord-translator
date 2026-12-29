/* Nocturne Discord Translator: service worker.
   Online engines (Google, DeepL) run here so the Discord page's own rules don't block them.
   Nothing is stored except a short in-memory cache and the translation counter. */

const cache = new Map();
const CACHE_MAX = 600;

function remember(key, value) {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, value);
}

/* Google: two free endpoints with separate limits. Requests that arrive within 80 ms for the
   same language go out together (one request for up to 25 messages), so auto-translate in a busy
   channel costs a handful of requests, not one per message. An endpoint that answers 429 rests
   for a minute while the other one takes over. */
const GOOGLE_BUSY = 'Google is busy right now. It usually clears within a minute. On-device or DeepL keep working meanwhile.';
const rest = { batch: 0, single: 0 };
const waiting = new Map();
const glang = (t) => (t === 'zh' ? 'zh-CN' : t === 'zh-Hant' ? 'zh-TW' : t);

async function googleBatch(texts, target) {
  const res = await fetch('https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=' + encodeURIComponent(glang(target)), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
    body: texts.map((t) => 'q=' + encodeURIComponent(t)).join('&'),
  });
  if (res.status === 429 || res.status === 503) { rest.batch = Date.now() + 60000; throw Object.assign(new Error(GOOGLE_BUSY), { busy: true }); }
  if (!res.ok) throw new Error(`Google answered ${res.status}.`);
  const data = await res.json();
  const rows = texts.length === 1 && typeof data[0] === 'string' ? [data] : data;
  return rows.map((r) => (Array.isArray(r) ? { text: r[0], source: r[1] || '' } : { text: String(r), source: '' }));
}

async function googleSingle(text, target) {
  const res = await fetch('https://translate.googleapis.com/translate_a/single?client=gtx&dt=t&dj=1&sl=auto&tl=' + encodeURIComponent(glang(target)), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
    body: 'q=' + encodeURIComponent(text),
  });
  if (res.status === 429 || res.status === 503) { rest.single = Date.now() + 60000; throw Object.assign(new Error(GOOGLE_BUSY), { busy: true }); }
  if (!res.ok) throw new Error(`Google answered ${res.status}.`);
  const data = await res.json();
  return { text: (data.sentences || []).map((x) => x.trans || '').join(''), source: data.src || '' };
}

async function googleRun(texts, target) {
  if (rest.batch < Date.now()) {
    try { return await googleBatch(texts, target); } catch (e) { if (!e.busy) throw e; }
  }
  if (rest.single < Date.now()) {
    const out = [];
    for (const t of texts) out.push(await googleSingle(t, target));
    return out;
  }
  throw new Error(GOOGLE_BUSY);
}

async function flush(target) {
  const items = waiting.get(target) || [];
  waiting.delete(target);
  while (items.length) {
    const chunk = [];
    let chars = 0;
    while (items.length && chunk.length < 25 && (chars + items[0].text.length < 4500 || !chunk.length)) { chars += items[0].text.length; chunk.push(items.shift()); }
    try {
      const rows = await googleRun(chunk.map((i) => i.text), target);
      chunk.forEach((i, n) => (rows[n]?.text ? i.resolve({ ...rows[n], engine: 'google' }) : i.reject(new Error('Google returned no translation.'))));
    } catch (e) { chunk.forEach((i) => i.reject(e)); }
  }
}

function google(text, target) {
  return new Promise((resolve, reject) => {
    if (!waiting.has(target)) { waiting.set(target, []); setTimeout(() => flush(target), 80); }
    waiting.get(target).push({ text, resolve, reject });
  });
}

const DEEPL_TARGET = { en: 'EN-US', pt: 'PT-PT', zh: 'ZH-HANS', 'zh-Hant': 'ZH-HANT', no: 'NB' };

async function deepl(text, target) {
  const { deeplKey } = await chrome.storage.local.get('deeplKey');
  if (!deeplKey) throw new Error('Add your DeepL key in the extension settings.');
  const host = deeplKey.trim().endsWith(':fx') ? 'https://api-free.deepl.com' : 'https://api.deepl.com';
  const res = await fetch(host + '/v2/translate', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'DeepL-Auth-Key ' + deeplKey.trim() },
    body: JSON.stringify({ text: [text], target_lang: DEEPL_TARGET[target] || target.toUpperCase() }),
  });
  if (res.status === 403) throw new Error('DeepL refused the key. Check it in the settings.');
  if (res.status === 456) throw new Error('Your DeepL character quota is used up for this month.');
  if (!res.ok) throw new Error(`DeepL answered ${res.status}.`);
  const data = await res.json();
  const t = data.translations?.[0];
  if (!t) throw new Error('DeepL returned no translation.');
  return { text: t.text, source: (t.detected_source_language || '').toLowerCase(), engine: 'deepl' };
}

async function count(chars) {
  const { stats = { messages: 0, chars: 0 } } = await chrome.storage.local.get('stats');
  stats.messages += 1;
  stats.chars += chars;
  await chrome.storage.local.set({ stats });
}

async function translate({ text, target, engine, source }) {
  const key = `${engine}|${target}|${text}`;
  if (cache.has(key)) return { ...cache.get(key), cached: true };
  const result = engine === 'deepl' ? await deepl(text, target) : await google(text, target);
  remember(key, result);
  count(text.length).catch(() => {});
  return result;
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type === 'nt:translate') {
    translate(msg).then((r) => reply({ ok: true, ...r }), (e) => reply({ ok: false, error: e.message || String(e) }));
    return true;
  }
  if (msg?.type === 'nt:hello' && _sender.tab?.id != null) {
    // Discord tab: the toolbar icon opens the rounded in-page panel instead of the square popup
    chrome.action.setPopup({ tabId: _sender.tab.id, popup: '' });
    reply({ ok: true });
    return false;
  }
  if (msg?.type === 'nt:media' && _sender.tab?.id != null) {
    media(msg, _sender.tab.id).then((r) => reply({ ok: true, ...r }), (e) => reply({ ok: false, error: e.message || String(e) }));
    return true;
  }
  if (msg?.type === 'nt:media-progress') {
    const tab = jobs.get(msg.reqId);
    if (tab != null) chrome.tabs.sendMessage(tab, msg).catch(() => {});
    return false;
  }
  if (msg?.type === 'nt:count') { count(msg.chars || 0).then(() => reply({ ok: true })); return true; }
  return false;
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'translate-draft') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id) chrome.tabs.sendMessage(tab.id, { type: 'nt:draft' }).catch(() => {});
});

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason === 'install') await chrome.storage.local.set({ stats: { messages: 0, chars: 0 } });
});

chrome.action.onClicked.addListener(async (tab) => {
  try { await chrome.tabs.sendMessage(tab.id, { type: 'nt:panel' }); }
  catch {
    // the page lost its content script (extension reloaded): fall back to the normal popup
    await chrome.action.setPopup({ tabId: tab.id, popup: 'popup/popup.html' });
    chrome.action.openPopup?.().catch(() => {});
  }
});

/* ---------- images and voice messages ----------
   Who does the work: "auto" picks the best one the user has set up (Gemini for images; Groq, then
   Gemini, for voice), otherwise it runs on this computer in the hidden offscreen page. A cloud
   provider that fails for a reason other than a bad key hands over to this computer. */
const jobs = new Map();          // reqId -> tabId, for progress
const NAME = { local: 'This computer', gemini: 'Gemini', groq: 'Groq' };

async function keys() { return chrome.storage.local.get(['geminiKey', 'groqKey']); }

function pick(kind, by, k) {
  if (by && by !== 'auto') return by;
  if (kind === 'image') return k.geminiKey ? 'gemini' : 'local';
  return k.groqKey ? 'groq' : k.geminiKey ? 'gemini' : 'local';
}

async function media({ kind, src, langs, by, model, reqId }, tabId) {
  const k = await keys();
  const who = pick(kind, by, k);
  jobs.set(reqId, tabId);
  try {
    if (who === 'gemini' || who === 'groq') {
      try {
        const text = who === 'gemini' ? await gemini(kind, src, k.geminiKey) : await groq(src, k.groqKey);
        return { text, by: NAME[who] };
      } catch (e) {
        if (e.key || by === who) throw e;           // a bad or missing key, or the user chose this one: say so
        const r = await local(kind, src, langs, model, reqId);
        return { ...r, by: NAME.local, why: `${NAME[who]} did not answer` };
      }
    }
    return { ...(await local(kind, src, langs, model, reqId)), by: NAME.local };
  } finally { jobs.delete(reqId); }
}

/* this computer */
let creating = null;
async function offscreen() {
  if (!chrome.offscreen) return framePage(); // Firefox has no offscreen API
  if (await chrome.offscreen.hasDocument?.()) return;
  creating = creating || chrome.offscreen.createDocument({
    url: 'offscreen/offscreen.html',
    reasons: ['WORKERS'],
    justification: 'Reads text in images and transcribes voice messages on this computer.',
  }).catch((e) => { if (!/single offscreen/i.test(e.message)) throw e; });
  try { await creating; } finally { creating = null; }
}
/* Firefox runs this file as a background page, so the same hidden page goes in an iframe here */
async function framePage() {
  if (document.querySelector('iframe[data-offscreen]')) return creating;
  const f = document.createElement('iframe');
  f.dataset.offscreen = '';
  f.src = chrome.runtime.getURL('offscreen/offscreen.html');
  creating = new Promise((done) => { f.onload = () => done(); });
  document.body.append(f);
  return creating;
}
async function local(kind, src, langs, model, reqId) {
  await offscreen();
  const r = await chrome.runtime.sendMessage({ target: 'offscreen', op: kind === 'image' ? 'image' : 'voice', src, langs, model, reqId });
  if (!r?.ok) throw new Error(r?.error || 'Could not read it on this computer.');
  return { text: r.text };
}

/* fetch a Discord attachment as base64 for the cloud providers */
async function bytes(src) {
  const res = await fetch(src);
  if (!res.ok) throw new Error(`Could not load the file (${res.status}). Reload Discord and try again.`);
  const blob = await res.blob();
  if (blob.size > 19 * 1048576) throw new Error('This file is too big to read (over 19 MB).');
  return blob;
}
async function b64(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return btoa(s);
}
const keyErr = (msg) => Object.assign(new Error(msg), { key: true });

/* Gemini: free key from Google AI Studio. Reads text in images and transcribes audio. */
const GEMINI_MODELS = ['gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-2.5-flash'];
async function gemini(kind, src, key) {
  if (!key) throw keyErr('Add your free Gemini key in the extension (Keys tab).');
  const blob = await bytes(src);
  const mime = blob.type || (kind === 'image' ? 'image/png' : 'audio/ogg');
  const prompt = kind === 'image'
    ? 'Copy out all readable text in this image exactly as written, in its original language, keeping line breaks. Reply with the text only. If there is no text, reply with exactly NO_TEXT.'
    : 'Transcribe the speech in this audio exactly, in the language it is spoken in. Reply with the transcript only. If there is no speech, reply with exactly NO_SPEECH.';
  const body = JSON.stringify({ contents: [{ parts: [{ inline_data: { mime_type: mime, data: await b64(blob) } }, { text: prompt }] }], generationConfig: { temperature: 0 } });
  let last = null;
  for (const model of GEMINI_MODELS) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key.trim() }, body,
    });
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      const j = await res.json().catch(() => ({}));
      if (/api key|permission|unauth/i.test(j.error?.message || '') || res.status !== 400) throw keyErr('Gemini did not accept the key. Check it in the Keys tab.');
      throw new Error('Gemini could not read this file.');
    }
    if (res.status === 404) { last = new Error('Gemini model not found.'); continue; }
    if (res.status === 429) { last = new Error('Gemini free limit reached for now. Try again in a minute.'); continue; }
    if (!res.ok) { last = new Error(`Gemini answered ${res.status}.`); continue; }
    const j = await res.json();
    const text = (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
    return /^NO_(TEXT|SPEECH)\.?$/.test(text) ? '' : text;
  }
  throw last || new Error('Gemini did not answer.');
}

/* Groq: free key, runs Whisper large-v3-turbo. Fastest and most accurate for voice. */
async function groq(src, key) {
  if (!key) throw keyErr('Add your free Groq key in the extension (Keys tab).');
  const blob = await bytes(src);
  const name = (new URL(src).pathname.split('/').pop() || 'voice.ogg').replace(/[^\w.-]/g, '') || 'voice.ogg';
  const form = new FormData();
  form.append('file', blob, /\.\w{2,4}$/.test(name) ? name : name + '.ogg');
  form.append('model', 'whisper-large-v3-turbo');
  form.append('response_format', 'json');
  form.append('temperature', '0');
  const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', { method: 'POST', headers: { authorization: 'Bearer ' + key.trim() }, body: form });
  if (res.status === 401 || res.status === 403) throw keyErr('Groq did not accept the key. Check it in the Keys tab.');
  if (res.status === 429) throw new Error('Groq free limit reached for now. Try again in a minute.');
  if (!res.ok) throw new Error(`Groq answered ${res.status}.`);
  return String((await res.json()).text || '').trim();
}
