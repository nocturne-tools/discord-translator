/* Nocturne Discord Translator: runs in the page's own world so it can reach Chrome's on-device
   Translator and LanguageDetector. It only answers requests from the extension's content
   script (same window, tagged messages) and never reads anything else on the page. */
(() => {
  const TAG = '__nocturneTranslator';
  const translators = new Map();
  let detector = null;

  const has = () => 'Translator' in self && 'LanguageDetector' in self;

  async function detect(text) {
    if (!detector) {
      const a = await LanguageDetector.availability();
      if (a === 'unavailable') throw new Error('unavailable');
      if (a !== 'available' && !navigator.userActivation?.isActive) throw new Error('needs-gesture');
      detector = await LanguageDetector.create();
    }
    const [best] = await detector.detect(text);
    return best && best.confidence > 0.45 ? best.detectedLanguage : null;
  }

  async function translator(source, target, progress) {
    const key = source + '>' + target;
    if (translators.has(key)) return translators.get(key);
    const a = await Translator.availability({ sourceLanguage: source, targetLanguage: target });
    if (a === 'unavailable') throw new Error('unavailable');
    if (a !== 'available' && !navigator.userActivation?.isActive) throw new Error('needs-gesture');
    const t = await Translator.create({
      sourceLanguage: source,
      targetLanguage: target,
      monitor(m) { m.addEventListener('downloadprogress', (e) => progress(e.loaded)); },
    });
    translators.set(key, t);
    return t;
  }

  window.addEventListener('message', async (e) => {
    const d = e.data;
    if (e.source !== window || !d || d[TAG] !== 'ask') return;
    const answer = (body) => window.postMessage({ [TAG]: 'answer', id: d.id, ...body }, '*');
    if (d.op === 'probe') { answer({ ok: has() }); return; }
    if (!has()) { answer({ ok: false, error: 'unavailable' }); return; }
    try {
      const source = d.source || (await detect(d.text));
      if (!source) throw new Error('unknown-language');
      if (source.split('-')[0] === d.target.split('-')[0]) { answer({ ok: true, same: true, source }); return; }
      const t = await translator(source, d.target, (p) => window.postMessage({ [TAG]: 'progress', id: d.id, p }, '*'));
      const text = await t.translate(d.text);
      answer({ ok: true, text, source, engine: 'device' });
    } catch (err) {
      answer({ ok: false, error: err?.message || String(err) });
    }
  });
})();
