/* Nocturne Discord Translator: hidden page that does the "on this computer" work.
   Reads text in images with Tesseract and turns voice messages into text with Whisper. Both run here,
   on the user's machine: only the models and language data are downloaded (once, then cached). */

const url = (p) => chrome.runtime.getURL(p);

/* ---------- progress back to the tab that asked ---------- */
function progress(reqId, label, p) {
  chrome.runtime.sendMessage({ type: 'nt:media-progress', reqId, label, p }, () => void chrome.runtime.lastError);
}

async function fetchBytes(src) {
  const res = await fetch(src);
  if (!res.ok) throw new Error(`Could not load the file (${res.status}). Reload Discord and try again.`);
  return res;
}

/* ---------- images: Tesseract ---------- */
const TESS = {
  ar: 'ara', bg: 'bul', bn: 'ben', cs: 'ces', da: 'dan', de: 'deu', el: 'ell', en: 'eng', es: 'spa', et: 'est',
  fa: 'fas', fi: 'fin', fil: 'tgl', fr: 'fra', he: 'heb', hi: 'hin', hr: 'hrv', hu: 'hun', id: 'ind', it: 'ita',
  ja: 'jpn', ko: 'kor', lt: 'lit', lv: 'lav', ms: 'msa', nl: 'nld', no: 'nor', pl: 'pol', pt: 'por', ro: 'ron',
  ru: 'rus', sk: 'slk', sl: 'slv', sr: 'srp', sv: 'swe', sw: 'swa', ta: 'tam', th: 'tha', tr: 'tur', uk: 'ukr',
  ur: 'urd', vi: 'vie', zh: 'chi_sim', 'zh-Hant': 'chi_tra',
};
let tess = null;          // { worker, langs }
let tessReq = null;

async function readImage({ src, langs, reqId }) {
  const want = [...new Set(['eng', ...langs.map((l) => TESS[l] || TESS[String(l).split('-')[0]]).filter(Boolean)])].slice(0, 3).join('+');
  tessReq = reqId;
  const logger = (m) => {
    if (/loading|initializ/i.test(m.status)) progress(tessReq, 'Getting the language data for image reading', m.progress || 0);
    else if (m.status === 'recognizing text') progress(tessReq, 'Reading the image', m.progress || 0);
  };
  if (!tess) {
    const worker = await Tesseract.createWorker(want, 1, {
      workerPath: url('vendor/tesseract/worker.min.js'),
      corePath: url('vendor/tesseract/tesseract-core-simd-lstm.wasm.js'),
      workerBlobURL: false,
      logger,
    });
    tess = { worker, langs: want };
  } else if (tess.langs !== want) {
    await tess.worker.reinitialize(want, 1);
    tess.langs = want;
  }
  const blob = await (await fetchBytes(src)).blob();
  // Tesseract reads dark text on a light page. Screenshots and dark-mode UIs are the opposite, so
  // the picture is made grey, stretched in contrast, scaled up when small and flipped to dark-on-light.
  // If nothing comes out, the other way round gets one more try.
  const first = await prepare(blob, null);
  let text = await recognize(first.blob);
  if (!text) text = await recognize((await prepare(blob, !first.inverted)).blob);
  return { text };
}

async function recognize(img) {
  const { data } = await tess.worker.recognize(img);
  // keep lines Tesseract is reasonably sure about, so noise from photos doesn't become "text"
  const lines = (data.lines || data.blocks?.flatMap((b) => b.paragraphs.flatMap((p) => p.lines)) || [])
    .filter((l) => l.confidence > 45 && /\p{L}{2}|\d{2}/u.test(l.text)).map((l) => l.text.trim());
  return (lines.length ? lines.join('\n') : (data.confidence > 55 ? data.text : '')).trim();
}

async function prepare(blob, invert) {
  const bmp = await createImageBitmap(blob);
  const scale = Math.min(3, Math.max(1, 1800 / Math.max(bmp.width, 1)));
  const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const img = ctx.getImageData(0, 0, w, h), d = img.data;
  const hist = new Uint32Array(256);
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) { const g = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000 | 0; d[i] = g; hist[g]++; sum += g; }
  const n = d.length / 4;
  const flip = invert ?? sum / n < 120;        // mostly dark picture: the text is the light part
  // stretch between the 2nd and 98th percentile
  let lo = 0, hi = 255, acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= n * 0.02) { lo = v; break; } }
  acc = 0;
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= n * 0.02) { hi = v; break; } }
  const span = Math.max(1, hi - lo);
  for (let i = 0; i < d.length; i += 4) {
    let g = Math.max(0, Math.min(255, ((d[i] - lo) * 255) / span));
    if (flip) g = 255 - g;
    d[i] = d[i + 1] = d[i + 2] = g; d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return { blob: await canvas.convertToBlob({ type: 'image/png' }), inverted: flip };
}

/* ---------- voice: Whisper ---------- */
const MODELS = { tiny: 'onnx-community/whisper-tiny', base: 'onnx-community/whisper-base' };
let asr = null;           // { name, pipe }
let tf = null;

async function decode(res) {
  const buf = await res.arrayBuffer();
  // decoding into a 16 kHz context resamples to what Whisper expects
  const ctx = new OfflineAudioContext(1, 1, 16000);
  const audio = await ctx.decodeAudioData(buf);
  if (audio.numberOfChannels === 1) return audio.getChannelData(0);
  const a = audio.getChannelData(0), b = audio.getChannelData(1), out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = (a[i] + b[i]) / 2;
  return out;
}

async function transcribe({ src, model, reqId }) {
  const name = MODELS[model] || MODELS.base;
  if (!tf) {
    tf = await import('../vendor/transformers/transformers.min.js');
    tf.env.allowLocalModels = false;
    tf.env.backends.onnx.wasm.wasmPaths = { mjs: url('vendor/ort/ort-wasm-simd-threaded.mjs'), wasm: url('vendor/ort/ort-wasm-simd-threaded.wasm') };
    tf.env.backends.onnx.wasm.numThreads = 1;
    tf.env.backends.onnx.wasm.proxy = false;
  }
  if (!asr || asr.name !== name) {
    const files = new Map();
    asr = { name, pipe: await tf.pipeline('automatic-speech-recognition', name, {
      device: 'wasm',
      dtype: 'q8',
      progress_callback: (p) => {
        if (p.status !== 'progress' || !p.total) return;
        files.set(p.file, [p.loaded, p.total]);
        let l = 0, t = 0; for (const [a, b] of files.values()) { l += a; t += b; }
        progress(reqId, `Getting the speech model (${Math.round(t / 1048576)} MB, only once)`, l / t);
      },
    }) };
  }
  const audio = await decode(await fetchBytes(src));
  if (audio.length < 1600) return { text: '' };
  progress(reqId, 'Listening', -1);
  const out = await asr.pipe(audio, { chunk_length_s: 30, stride_length_s: 5, task: 'transcribe' });
  return { text: String(out?.text || '').trim() };
}

/* ---------- requests from the service worker ---------- */
chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg?.target !== 'offscreen') return false;
  const job = msg.op === 'image' ? readImage(msg) : msg.op === 'voice' ? transcribe(msg) : null;
  if (!job) return false;
  job.then((r) => reply({ ok: true, ...r }), (e) => reply({ ok: false, error: e?.message || String(e) }));
  return true;
});
