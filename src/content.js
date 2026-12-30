/* Nocturne Discord Translator: content script on discord.com.
   Reads only the text of messages the user asks to translate (or, with auto-translate on,
   messages visible in the chosen channels) and the draft in the message box when the user
   asks to translate it. It never sends messages and never touches accounts. */
(() => {
  if (window.__ntTranslator) return;
  window.__ntTranslator = true;

  let S = { ...NT_DEFAULTS };
  const done = new Map();          // messageId -> { src, result }
  const busy = new Set();
  const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h9"/><path d="M8.5 3v2"/><path d="M11 5c-.6 3.6-3 6.6-6.5 8"/><path d="M6.5 8.5c1 2 2.8 3.6 5 4.5"/><path d="M12.5 21l4-9 4 9"/><path d="M14 17.8h5"/></svg>';
  const ARROW = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 6h8M7 3l3 3-3 3"/></svg>';
  const XICON = '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M3 3l8 8M11 3l-8 8"/></svg>';
  const ENGINE_NAME = { device: 'On-device', google: 'Google', deepl: 'DeepL' };
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- helpers ---------- */
  const alive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };
  const el = (tag, cls, html) => { const n = document.createElement(tag); if (cls) n.className = cls; if (html != null) n.innerHTML = html; return n; };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const channelId = () => location.pathname.split('/')[3] || '';
  const worthIt = (t) => (t.match(/\p{L}/gu) || []).length >= 2;

  function messageText(content) {
    const c = content.cloneNode(true);
    c.querySelectorAll('pre, [class*="timestamp"], [class*="edited"], .nt-tr, .nt-note').forEach((n) => n.remove());
    c.querySelectorAll('img[alt]').forEach((img) => img.replaceWith(document.createTextNode(img.alt)));
    return (c.textContent || '').replace(/\u200b|\ufeff/g, '').trim();
  }

  function contentOf(li) {
    return [...li.querySelectorAll('[id^="message-content-"]')].find((n) => !/replied|repliedText/i.test(n.className)) || null;
  }
  const idOf = (content) => content.id.replace('message-content-', '');

  /* ---------- engines ---------- */
  let bridgeSeq = 0;
  const pending = new Map();
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window || !d || !pending.has(d.id)) return;
    if (d.__nocturneTranslator === 'progress') { pending.get(d.id).onProgress?.(d.p); return; }
    if (d.__nocturneTranslator === 'answer') { pending.get(d.id).resolve(d); pending.delete(d.id); }
  });
  function askBridge(body, onProgress) {
    return new Promise((resolve) => {
      const id = 'nt' + (++bridgeSeq) + Math.random().toString(36).slice(2, 7);
      pending.set(id, { resolve, onProgress });
      window.postMessage({ __nocturneTranslator: 'ask', id, ...body }, '*');
      setTimeout(() => { if (pending.has(id)) { pending.delete(id); resolve({ ok: false, error: 'timeout' }); } }, 60000);
    });
  }

  function online(text, target, engine) {
    return new Promise((resolve, reject) => {
      if (!alive()) { reject(new Error('The extension was updated. Reload Discord to keep translating.')); return; }
      chrome.runtime.sendMessage({ type: 'nt:translate', text, target, engine }, (r) => {
        if (chrome.runtime.lastError) { reject(new Error('The extension is not responding. Reload Discord.')); return; }
        r?.ok ? resolve(r) : reject(new Error(r?.error || 'Translation failed.'));
      });
    });
  }

  const DEVICE_ERRORS = {
    unavailable: 'On-device translation is not available for this language pair in your Chrome. Switch the engine to Auto or Google.',
    'needs-gesture': 'Click Translate once more to download the on-device language pack.',
    'unknown-language': 'Could not tell which language this is.',
    timeout: 'On-device translation took too long.',
  };

  /* Engine order. The picked engine goes first; when it can't run here (Brave and Firefox have no
     on-device translator, DeepL without a key, Google busy) the next one takes over, so a message
     never ends in a dead end. The card says which engine did the work. */
  const ORDER = { auto: ['device', 'google'], device: ['device', 'google'], google: ['google', 'device'], deepl: ['deepl', 'google'] };
  function whyNot(picked, err) {
    if (picked === 'device') {
      if (noDevice) return 'on-device is not in this browser';
      if (err?.code === 'unavailable') return 'no on-device pack for this language';
      if (err?.code === 'needs-gesture') return 'language pack not downloaded yet';
      return 'on-device failed';
    }
    if (picked === 'deepl') return /key/i.test(err?.message || '') ? 'DeepL needs a key' : 'DeepL did not answer';
    return 'Google was busy';
  }
  let noDevice = false;

  async function viaDevice(text, target, onProgress) {
    const r = await askBridge({ op: 'translate', text, target }, onProgress);
    if (r.ok) return r.same ? { same: true, source: r.source } : { text: r.text, source: r.source, engine: 'device', local: true };
    if (r.error === 'unavailable' && !(await askBridge({ op: 'probe' })).ok) noDevice = true;
    throw Object.assign(new Error(DEVICE_ERRORS[r.error] || 'On-device translation failed.'), { code: r.error });
  }

  async function translate(text, target, onProgress) {
    const order = ORDER[S.engine] || ORDER.auto;
    let firstErr = null, skipped = null;
    for (const eng of order) {
      if (eng === 'device' && noDevice) { skipped = skipped || 'device'; continue; }
      try {
        const r = eng === 'device' ? await viaDevice(text, target, onProgress) : await online(text, target, eng);
        if (r.same || ntSameLang(r.source, target)) return { same: true, source: r.source };
        if (r.local && alive()) chrome.runtime.sendMessage({ type: 'nt:count', chars: text.length }, () => void chrome.runtime.lastError);
        const picked = order[0];
        if (S.engine !== 'auto' && eng !== picked) r.why = whyNot(picked, firstErr);
        return r;
      } catch (e) {
        firstErr = firstErr || e;
        skipped = skipped || eng;
      }
    }
    throw firstErr || new Error('Translation failed.');
  }

  /* ---------- height animation that keeps the chat pinned to the bottom ---------- */
  function scrollerOf(node) { return node.closest('[class*="scroller"]'); }
  function morph(box, change) {
    const sc = scrollerOf(box);
    const pinned = sc && sc.scrollHeight - sc.scrollTop - sc.clientHeight < 40;
    const h0 = box.getBoundingClientRect().height;
    change();
    if (pinned) sc.scrollTop = sc.scrollHeight;
    if (reduced) return;
    const h1 = box.getBoundingClientRect().height;
    if (Math.abs(h1 - h0) < 1) return;
    const a = box.animate([{ height: h0 + 'px' }, { height: h1 + 'px' }], { duration: 300, easing: 'cubic-bezier(.23,1,.32,1)' });
    if (pinned) {
      const tick = () => { sc.scrollTop = sc.scrollHeight; if (a.playState === 'running') requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    }
  }

  /* ---------- translation block ---------- */
  function skeleton(len) {
    const lines = Math.min(3, Math.max(1, Math.ceil(len / 70)));
    const w = [92, 78, 54];
    return '<div class="nt-sk">' + Array.from({ length: lines }, (_, i) => `<i style="width:${lines === 1 ? Math.min(92, 24 + len * 1.2) : w[i]}%"></i>`).join('') + '</div>';
  }

  function words(text) {
    let i = 0;
    return text.split(/(\s+)/).map((part) => (/^\s+$/.test(part) || !part ? esc(part) : `<span class="nt-w" style="--i:${Math.min(i++, 45)}">${esc(part)}</span>`)).join('');
  }

  /* Types the translation out. A hidden copy of the full text holds the final height (so the chat
     doesn't jump while it types); the visible layer grows on top with a violet tip on the newest letters. */
  function typeInto(box, text) {
    box.innerHTML = `<span class="nt-ghost" aria-hidden="true">${esc(text)}</span><span class="nt-typed"></span>`;
    const typed = box.querySelector('.nt-typed');
    const chars = [...text];
    const total = Math.min(1100, Math.max(320, chars.length * 16));
    const tip = 14;
    const t0 = performance.now();
    box.classList.add('is-typing');
    const step = (t) => {
      if (!typed.isConnected) return;
      const k = Math.min(1, (t - t0) / total);
      const n = Math.round(chars.length * (1 - (1 - k) ** 2));
      const cut = Math.max(0, n - tip);
      typed.innerHTML = esc(chars.slice(0, cut).join('')) + `<span class="nt-ink">${esc(chars.slice(cut, n).join(''))}</span><i class="nt-caret"></i>`;
      if (k < 1) requestAnimationFrame(step);
      else { box.textContent = text; box.classList.remove('is-typing'); }
    };
    requestAnimationFrame(step);
  }

  /* The original, shown above its translation, as a muted quote. Discord indents message text with
     its own left padding (it sits next to the avatar), so the quote bar goes where that padding ends. */
  function quote(content, on) {
    if (!on) { content.classList.remove('nt-orig-quote'); content.style.removeProperty('--nt-pl'); return; }
    content.style.removeProperty('--nt-pl');
    content.classList.remove('nt-orig-quote');
    content.style.setProperty('--nt-pl', getComputedStyle(content).paddingLeft);
    content.classList.add('nt-orig-quote');
  }

  function blockFor(content) {
    let b = content.nextElementSibling;
    return b && b.classList.contains('nt-tr') ? b : null;
  }

  function setToolbarState(li, on) {
    li.querySelectorAll('.nt-tbtn').forEach((b) => { b.dataset.ntOn = on ? '1' : ''; b.dataset.ntTip = on ? 'Hide translation' : 'Translate'; });
  }

  function removeBlock(content, animate = true) {
    const b = blockFor(content);
    content.classList.remove('nt-orig-hidden'); quote(content, false);
    if (!b) return;
    const li = content.closest('li');
    if (li) setToolbarState(li, false);
    if (!animate || reduced) { b.remove(); return; }
    const h = b.getBoundingClientRect().height;
    b.animate([{ height: h + 'px', opacity: 1 }, { height: '0px', opacity: 0 }], { duration: 220, easing: 'ease-in' }).onfinish = () => b.remove();
  }

  function renderDone(b, content, res) {
    const replace = S.display === 'replace';
    b.classList.toggle('nt-tr--replace', replace);
    b.dataset.state = 'done';
    const from = res.source ? ntLangName(res.source) : 'Detected';
    b.querySelector('.nt-tr__card').innerHTML =
      `<div class="nt-tr__text">${esc(res.text)}</div>` +
      `<div class="nt-tr__meta"><span class="nt-pair">${ICON}${esc(from)}${ARROW}${esc(ntLangName(S.readLang))}</span>` +
      `<span class="nt-sep"></span><span class="nt-eng"${res.why ? ` title="Used because ${esc(res.why)}"` : ''}>${ENGINE_NAME[res.engine] || 'Google'}${res.why ? `<em>, ${esc(res.why)}</em>` : ''}</span>` +
      `<span class="nt-acts"><button class="nt-link" data-act="copy" type="button">Copy</button>` +
      `<button class="nt-link" data-act="${replace ? 'orig' : 'hide'}" type="button">${replace ? 'Show original' : 'Hide'}</button></span></div>`;
    content.classList.toggle('nt-orig-hidden', replace);
    quote(content, false);
    if (!reduced && !res.instant) { b.classList.remove('nt-tr--fresh'); void b.offsetWidth; b.classList.add('nt-tr--fresh'); typeInto(b.querySelector('.nt-tr__text'), res.text); }
  }

  function renderError(b, msg) {
    b.dataset.state = 'error';
    b.querySelector('.nt-tr__card').innerHTML = `<div class="nt-tr__meta nt-tr__meta--err"><span class="nt-err">${ICON}${esc(msg)}</span><span class="nt-acts"><button class="nt-link" data-act="retry" type="button">Try again</button><button class="nt-link" data-act="hide" type="button">Close</button></span></div>`;
  }

  async function translateMessage(content, { manual } = {}) {
    const id = idOf(content);
    const li = content.closest('li');
    const src = messageText(content);
    if (!src || busy.has(id)) return;
    if (!worthIt(src)) { if (manual) note(content, 'Nothing to translate here'); return; }

    const cached = done.get(id);
    let b = blockFor(content);
    if (cached && cached.src === src && cached.target === S.readLang) {
      if (cached.result.same) { if (manual) note(content, `Already in ${ntLangName(S.readLang)}`); return; }
      if (!b) { b = makeBlock(); morph(b, () => { content.after(b); renderDone(b, content, { ...cached.result, instant: true }); }); }
      if (li) setToolbarState(li, true);
      return;
    }

    busy.add(id);
    if (manual) {
      if (!b) { b = makeBlock(); b.dataset.state = 'loading'; b.querySelector('.nt-tr__card').innerHTML = skeleton(src.length); morph(b, () => content.after(b)); }
      if (li) setToolbarState(li, true);
    }
    try {
      const result = await translate(src, S.readLang, (p) => {
        const card = b?.querySelector('.nt-tr__card');
        if (card && b.dataset.state === 'loading') card.dataset.progress = Math.round(p * 100);
      });
      done.set(id, { src, target: S.readLang, result });
      if (result.same) {
        if (b) removeBlock(content, true);
        if (manual) note(content, `Already in ${ntLangName(S.readLang)}`);
        return;
      }
      if (!content.isConnected) return;
      if (!b) { b = makeBlock(); content.after(b); }
      morph(b, () => renderDone(b, content, result));
      if (li) setToolbarState(li, true);
    } catch (err) {
      if (manual && b && b.isConnected) morph(b, () => renderError(b, err.message));
    } finally {
      busy.delete(id);
    }
  }

  function makeBlock() {
    const b = el('div', 'nt-tr');
    b.appendChild(el('div', 'nt-tr__card'));
    return b;
  }

  function note(content, text) {
    const old = content.parentElement?.querySelector(':scope > .nt-note');
    if (old) old.remove();
    const n = el('div', 'nt-note', ICON.replace('<svg', '<svg width="13" height="13"') + esc(text));
    content.after(n);
    setTimeout(() => n.remove(), 2500);
  }

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('.nt-tr [data-act]');
    if (!btn) return;
    const b = btn.closest('.nt-tr');
    const content = b.previousElementSibling;
    if (!content) return;
    const act = btn.dataset.act;
    if (act === 'hide') removeBlock(content);
    else if (act === 'retry') { done.delete(idOf(content)); b.remove(); translateMessage(content, { manual: true }); }
    else if (act === 'copy') {
      const t = b.querySelector('.nt-tr__text')?.textContent || '';
      navigator.clipboard.writeText(t).then(() => { btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = 'Copy'; }, 1400); });
    } else if (act === 'orig') {
      const hidden = content.classList.toggle('nt-orig-hidden');
      quote(content, !hidden);
      btn.textContent = hidden ? 'Show original' : 'Hide original';
    }
  }, true);

  /* ---------- tooltips for our buttons (on the page, so nothing clips them) ---------- */
  let tipEl = null;
  function hideTip() { tipEl?.remove(); tipEl = null; }
  document.addEventListener('mouseover', (e) => {
    const t = e.target.closest?.('.nt-tbtn, .nt-pill');
    if (!t) { if (tipEl) hideTip(); return; }
    const text = t.dataset.ntTip;
    if (!text) return;
    if (tipEl?.dataset.for === text && tipEl.isConnected) return;
    hideTip();
    const r = t.getBoundingClientRect();
    tipEl = el('div', 'nt-tip', esc(text));
    tipEl.dataset.for = text;
    tipEl.style.left = (r.left + r.width / 2) + 'px';
    tipEl.style.top = r.top + 'px';
    document.body.appendChild(tipEl);
  }, true);
  document.addEventListener('mousedown', hideTip, true);
  addEventListener('scroll', hideTip, true);

  /* ---------- settings panel ----------
     On Discord the toolbar icon opens the settings as a rounded panel inside the page (the browser's
     own popup window is always square). It is the same settings page, loaded in a frame. */
  let panel = null;
  function closePanel() {
    if (!panel) return;
    const p = panel; panel = null;
    removeEventListener('message', p.onMsg); document.removeEventListener('pointerdown', p.onDown, true); document.removeEventListener('keydown', p.onKey, true);
    if (reduced) p.el.remove(); else { p.el.dataset.closing = '1'; setTimeout(() => p.el.remove(), 180); }
  }
  function togglePanel() {
    if (panel) { closePanel(); return; }
    const wrap = el('div', 'nt-panel');
    const frame = el('iframe', 'nt-panel__frame');
    frame.src = chrome.runtime.getURL('popup/popup.html?panel=1');
    frame.title = 'Nocturne Discord Translator settings';
    wrap.appendChild(frame);
    document.body.appendChild(wrap);
    const onMsg = (e) => {
      if (e.source !== frame.contentWindow || !e.data) return;
      if (e.data.ntPanelH) wrap.style.height = Math.min(e.data.ntPanelH, innerHeight - 24) + 'px';
      if (e.data.ntPanelClose) closePanel();
    };
    const onDown = (e) => { if (!wrap.contains(e.target)) closePanel(); };
    const onKey = (e) => { if (e.key === 'Escape') closePanel(); };
    addEventListener('message', onMsg);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    panel = { el: wrap, onMsg, onDown, onKey };
  }

  /* ---------- images and voice messages ----------
     "Read text" on an image and "Transcribe" on a voice message. The extension's service worker decides
     who does the work (this computer, or Gemini / Groq when the user added a key), the result shows in
     the same card as a translation, translated too when it isn't in the user's language. */
  const MIC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>';
  const SCAN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/><path d="M8 9.5h8M8 12.5h8M8 15.5h5"/></svg>';
  const mediaJobs = new Map();
  const ATTACH = /^https:\/\/(cdn\.discordapp\.com|[\w-]+\.discordapp\.net)\//;

  function cleanSrc(u) {
    try { const x = new URL(u, location.href); ['format', 'width', 'height', 'quality'].forEach((k) => x.searchParams.delete(k)); return x.href; } catch { return u; }
  }
  function accessoriesOf(li) { return li.querySelector('[id^="message-accessories-"]') || li; }
  function topIn(box, node) { let n = node; while (n.parentElement && n.parentElement !== box) n = n.parentElement; return n.parentElement === box ? n : node; }

  function audioSrc(a) { return a.currentSrc || a.src || a.querySelector('source')?.src || ''; }
  function imageOk(img) { const r = img.getBoundingClientRect(); return r.width >= 110 && r.height >= 50 && ATTACH.test(img.currentSrc || img.src || ''); }
  function imageSrc(img) {
    const wrap = img.closest('[class*="imageWrapper"], [class*="mosaicItem"], [class*="imageContainer"]') || img.parentElement;
    const a = wrap?.querySelector('a[href]') || img.closest('a[href]');
    return cleanSrc(a && ATTACH.test(a.href) && /\/attachments\//.test(a.href) ? a.href : (img.currentSrc || img.src));
  }
  function mediaOf(li) {
    const box = accessoriesOf(li);
    const audio = [...box.querySelectorAll('audio')].find((a) => ATTACH.test(audioSrc(a)));
    if (audio && S.mediaVoice) return { kind: 'voice', src: cleanSrc(audioSrc(audio)), anchor: topIn(box, audio), li };
    const link = box.querySelector('a[href*="/attachments/"][href*=".ogg"], a[href*="/attachments/"][href*=".mp3"], a[href*="/attachments/"][href*=".m4a"], a[href*="/attachments/"][href*=".wav"]');
    if (link && S.mediaVoice) return { kind: 'voice', src: cleanSrc(link.href), anchor: topIn(box, link), li };
    const img = [...box.querySelectorAll('img')].find(imageOk);
    if (img && S.mediaImages) return { kind: 'image', src: imageSrc(img), anchor: topIn(box, img), li };
    return null;
  }

  /* hover button on images */
  const IMG_WRAP = '[class*="imageWrapper"], [class*="mosaicItem"], [class*="imageContainer"], [class*="imageContent"], [class*="embedImage"], [class*="embedThumbnail"]';
  document.addEventListener('mouseover', (e) => {
    if (!S.enabled || !S.mediaImages || e.target.closest?.('.nt-ibtn')) return;
    if (!e.target.closest?.('li[id^="chat-messages-"]')) return;
    // Discord lays links and click areas over the picture, so the pointer is rarely on the img itself
    const wrap = e.target.closest(IMG_WRAP) || (e.target.tagName === 'IMG' ? e.target.parentElement : null);
    const img = wrap && (wrap.tagName === 'IMG' ? wrap : [...wrap.querySelectorAll('img')].find(imageOk));
    if (!img || !imageOk(img)) return;
    if (wrap.querySelector(':scope > .nt-ibtn')) return;
    if (getComputedStyle(wrap).position === 'static') wrap.style.position = 'relative';
    const btn = el('button', 'nt-ibtn', SCAN + '<span>Read text</span>');
    btn.type = 'button';
    btn.setAttribute('aria-label', 'Read the text in this image');
    const stop = (ev) => { ev.preventDefault(); ev.stopPropagation(); };
    btn.addEventListener('pointerdown', stop);
    btn.addEventListener('mousedown', stop);
    btn.addEventListener('click', (ev) => {
      stop(ev);
      const li = img.closest('li[id^="chat-messages-"]');
      const box = accessoriesOf(li);
      runMedia({ kind: 'image', src: imageSrc(img), anchor: topIn(box, img), li });
    });
    wrap.appendChild(btn);
  }, true);

  /* "Transcribe" under voice messages and audio files */
  function injectVoiceButtons() {
    if (!S.enabled || !S.mediaVoice) { document.querySelectorAll('.nt-vbtn').forEach((n) => n.remove()); return; }
    document.querySelectorAll('li[id^="chat-messages-"] [id^="message-accessories-"]').forEach((box) => {
      const li = box.closest('li');
      const m = mediaOf(li);
      if (!m || m.kind !== 'voice') return;
      const next = m.anchor.nextElementSibling;
      if (next?.classList.contains('nt-vbtn') || next?.classList.contains('nt-md')) return;
      const btn = el('button', 'nt-vbtn', MIC + '<span>Transcribe</span>');
      btn.type = 'button';
      btn.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); const mm = mediaOf(li); if (mm) runMedia(mm); });
      m.anchor.after(btn);
    });
  }

  function mediaBlock(anchor) {
    let n = anchor.nextElementSibling;
    if (n?.classList.contains('nt-vbtn')) n = n.nextElementSibling;
    return n?.classList.contains('nt-md') ? n : null;
  }

  async function runMedia(m) {
    const old = mediaBlock(m.anchor);
    if (old && old.dataset.state !== 'error') { const h = old.getBoundingClientRect().height; if (reduced) old.remove(); else old.animate([{ height: h + 'px', opacity: 1 }, { height: '0px', opacity: 0 }], { duration: 200, easing: 'ease-in' }).onfinish = () => old.remove(); return; }
    old?.remove();
    const b = el('div', 'nt-md');
    b.dataset.kind = m.kind;
    b.dataset.state = 'loading';
    b.appendChild(el('div', 'nt-tr__card', `<div class="nt-md__prog"><span>${m.kind === 'image' ? 'Reading the image' : 'Listening'}</span><i></i></div>${skeleton(80)}`));
    const after = m.anchor.nextElementSibling?.classList.contains('nt-vbtn') ? m.anchor.nextElementSibling : m.anchor;
    morph(b, () => after.after(b));
    const reqId = 'md' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    mediaJobs.set(reqId, (label, p) => {
      const pr = b.querySelector('.nt-md__prog');
      if (!pr) return;
      pr.querySelector('span').textContent = label;
      pr.querySelector('i').textContent = p >= 0 ? Math.round(p * 100) + '%' : '';
      pr.style.setProperty('--p', p >= 0 ? p : 0);
    });
    try {
      if (!alive()) throw new Error('The extension was updated. Reload Discord to keep going.');
      const r = await new Promise((resolve) => chrome.runtime.sendMessage({
        type: 'nt:media', kind: m.kind, src: m.src, langs: [S.readLang, S.writeLang],
        by: m.kind === 'image' ? S.imageBy : S.voiceBy, model: S.speechModel, reqId,
      }, (x) => resolve(chrome.runtime.lastError ? { ok: false, error: 'The extension is not responding. Reload Discord.' } : x)));
      if (!r?.ok) throw new Error(r?.error || 'Could not read it.');
      const text = (r.text || '').trim();
      if (!worthIt(text)) { morph(b, () => renderMediaEmpty(b, m.kind, r.by)); return; }
      let tr = null, trErr = '';
      try { tr = await translate(text, S.readLang); } catch (e) { trErr = e.message; }
      morph(b, () => renderMedia(b, { kind: m.kind, text, tr, by: r.by, why: r.why, trErr }));
    } catch (err) {
      morph(b, () => { renderError(b, err.message); b.dataset.state = 'error'; });
    } finally { mediaJobs.delete(reqId); }
  }

  function mediaLabel(kind) { return (kind === 'image' ? SCAN : MIC) + (kind === 'image' ? 'Text in image' : 'Voice message'); }

  function renderMediaEmpty(b, kind, by) {
    b.dataset.state = 'empty';
    b.querySelector('.nt-tr__card').innerHTML = `<div class="nt-tr__meta nt-tr__meta--err"><span class="nt-err nt-err--soft">${kind === 'image' ? SCAN : MIC}${kind === 'image' ? 'No readable text in this image' : 'No speech in this voice message'}</span><span class="nt-acts"><button class="nt-link" data-act="hide" type="button">Close</button></span></div>`;
  }

  function renderMedia(b, { kind, text, tr, by, why, trErr }) {
    b.dataset.state = 'done';
    const translated = tr && !tr.same && tr.text;
    const lang = translated ? `${esc(ntLangName(tr.source))}${ARROW}${esc(ntLangName(S.readLang))}` : tr?.source ? esc(ntLangName(tr.source)) : '';
    const who = esc(by || '') + (translated ? ' + ' + (ENGINE_NAME[tr.engine] || 'Google') : '');
    b.querySelector('.nt-tr__card').innerHTML =
      (translated ? `<div class="nt-md__orig">${esc(text)}</div>` : '') +
      `<div class="nt-tr__text">${esc(translated ? tr.text : text)}</div>` +
      `<div class="nt-tr__meta"><span class="nt-pair">${mediaLabel(kind)}</span>` +
      (lang ? `<span class="nt-sep"></span><span class="nt-pair nt-pair--lang">${lang}</span>` : '') +
      `<span class="nt-sep"></span><span class="nt-eng"${why || trErr ? ` title="${esc(why || trErr)}"` : ''}>${who}${why ? `<em>, ${esc(why)}</em>` : ''}${trErr ? '<em>, not translated</em>' : ''}</span>` +
      `<span class="nt-acts"><button class="nt-link" data-act="copy" type="button">Copy</button><button class="nt-link" data-act="hide" type="button">Hide</button></span></div>`;
    if (!reduced) { b.classList.remove('nt-tr--fresh'); void b.offsetWidth; b.classList.add('nt-tr--fresh'); typeInto(b.querySelector('.nt-tr__text'), translated ? tr.text : text); }
  }

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('.nt-md [data-act]');
    if (!btn) return;
    e.preventDefault(); e.stopPropagation();
    const b = btn.closest('.nt-md');
    const act = btn.dataset.act;
    if (act === 'hide') { const h = b.getBoundingClientRect().height; if (reduced) b.remove(); else b.animate([{ height: h + 'px', opacity: 1 }, { height: '0px', opacity: 0 }], { duration: 200, easing: 'ease-in' }).onfinish = () => b.remove(); }
    else if (act === 'copy') {
      const t = b.querySelector('.nt-tr__text')?.textContent || '';
      navigator.clipboard.writeText(t).then(() => { btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = 'Copy'; }, 1400); });
    } else if (act === 'retry') {
      const li = b.closest('li[id^="chat-messages-"]'); b.remove();
      const m = li && mediaOf(li); if (m) runMedia(m);
    }
  }, true);

  /* ---------- hover bar button ---------- */
  function injectToolbar(inner) {
    if (!S.enabled || !S.hoverButton || inner.querySelector('.nt-tbtn')) return;
    const li = inner.closest('li[id^="chat-messages-"]');
    const content = li && contentOf(li);
    if (!(content && messageText(content)) && !mediaOf(li)) return;
    const ref = inner.querySelector('[role="button"]');
    const btn = el('div', (ref ? ref.className + ' ' : '') + 'nt-tbtn', ICON);
    const svgClass = ref?.querySelector('svg')?.getAttribute('class');
    if (svgClass) btn.querySelector('svg').setAttribute('class', svgClass);
    btn.setAttribute('role', 'button');
    btn.setAttribute('tabindex', '0');
    btn.setAttribute('aria-label', 'Translate');
    const on = !!blockFor(content);
    btn.dataset.ntOn = on ? '1' : '';
    btn.dataset.ntTip = on ? 'Hide translation' : 'Translate';
    const go = (e) => {
      e.preventDefault(); e.stopPropagation();
      const c = contentOf(li);
      if (!(c && worthIt(messageText(c)))) { const m = mediaOf(li); if (m) runMedia(m); return; }
      if (blockFor(c)) removeBlock(c); else translateMessage(c, { manual: true });
    };
    btn.addEventListener('click', go);
    btn.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') go(e); });
    inner.prepend(btn);
  }

  /* ---------- auto-translate (only what is on screen) ---------- */
  const queue = [];
  let running = 0;
  function pump() {
    while (running < 2 && queue.length) {
      const c = queue.shift();
      if (!c.isConnected || !autoOn()) continue;
      running++;
      translateMessage(c).finally(() => { running--; pump(); });
    }
  }
  const io = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      io.unobserve(en.target);
      if (autoOn() && !blockFor(en.target)) { queue.push(en.target); }
    }
    pump();
  }, { rootMargin: '300px 0px' });

  function autoOn() {
    if (!S.enabled) return false;
    if (S.auto === 'all') return true;
    if (S.auto === 'channels') return S.autoChannels.includes(channelId());
    return false;
  }

  function watchAll() {
    if (!autoOn()) return;
    document.querySelectorAll('li[id^="chat-messages-"]').forEach((li) => { const c = contentOf(li); if (c) io.observe(c); });
  }

  /* ---------- composer: language button + live translation bar docked on the message box ---------- */
  const editorEl = () => document.querySelector('form [role="textbox"][data-slate-editor="true"]') || document.querySelector('[role="textbox"][data-slate-editor="true"]');
  const draftText = () => (editorEl()?.innerText || '').replace(/\ufeff|\u200b/g, '').replace(/\n{3,}/g, '\n\n').trim();
  const areaOf = (ed) => ed?.closest('[class*="channelTextArea"]') || ed?.closest('form');
  const shortCode = (c) => (c === 'zh-Hant' ? 'ZH' : String(c).split('-')[0].toUpperCase());
  const CHEV = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7.5 6 4.5 9 7.5"/></svg>';
  const CHECK = '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7.4 5.8 10 11 4"/></svg>';

  function injectPill() {
    if (!S.enabled || !S.composer) return;
    const ed = editorEl();
    const area = areaOf(ed);
    const buttons = area?.querySelector('[class*="buttons_"]') || area?.querySelector('[class*="buttons"]');
    if (!buttons || buttons.querySelector('.nt-pill')) return;
    const pill = el('button', 'nt-pill', ICON + `<span class="nt-pill__code">${esc(shortCode(S.writeLang))}</span>`);
    pill.type = 'button';
    pill.setAttribute('aria-label', `Translate while you type (${ntLangName(S.writeLang)})`);
    pill.setAttribute('aria-pressed', bar ? 'true' : 'false');
    pill.dataset.ntTip = bar ? 'Close translation bar' : `Write in ${ntLangName(S.writeLang)}`;
    pill.addEventListener('click', (e) => { e.preventDefault(); bar ? closeBar(true) : openBar(true); });
    buttons.prepend(pill);
  }
  function paintPills() {
    document.querySelectorAll('.nt-pill').forEach((p) => {
      p.querySelector('.nt-pill__code').textContent = shortCode(S.writeLang);
      p.setAttribute('aria-pressed', bar ? 'true' : 'false');
      p.dataset.ntTip = bar ? 'Close translation bar' : `Write in ${ntLangName(S.writeLang)}`;
      p.dataset.busy = bar?.busy ? '1' : '';
    });
  }

  let bar = null;   // { el, area, ro, src, result, seq, busy, timer, flash }

  function openBar(persist) {
    const ed = editorEl();
    const area = areaOf(ed);
    if (!area || bar) return;
    const b = el('div', 'nt-bar', `
      <button class="nt-bar__lang" type="button" aria-haspopup="listbox" aria-label="Language to write in">${ICON}<span></span>${CHEV}</button>
      <div class="nt-bar__text" aria-live="polite"></div>
      <div class="nt-bar__end">
        <button class="nt-use" type="button" disabled>Use<kbd>Tab</kbd></button>
        <button class="nt-x" type="button" aria-label="Close translation bar">${XICON}</button>
      </div>`);
    document.body.appendChild(b);
    bar = { el: b, area, src: null, result: null, seq: 0, busy: false, timer: 0, flash: 0 };
    bar.ro = new ResizeObserver(() => { placeBar(); liftChat(); });
    bar.ro.observe(area);
    bar.ro.observe(b);
    placeBar();
    liftChat();
    b.querySelector('.nt-bar__lang').addEventListener('click', (e) => { e.stopPropagation(); toggleMenu(); });
    b.querySelector('.nt-x').addEventListener('click', () => closeBar(true));
    b.querySelector('.nt-use').addEventListener('click', useResult);
    paintBar();
    liveNow();
    if (persist) save({ liveBar: true });
    paintPills();
  }

  function closeBar(persist) {
    if (!bar) return;
    const b = bar;
    bar = null;
    b.ro.disconnect();
    clearTimeout(b.timer); clearTimeout(b.flash);
    liftChat(0);
    closeMenu();
    if (reduced) b.el.remove();
    else { b.el.dataset.closing = '1'; setTimeout(() => b.el.remove(), 200); }
    if (persist) save({ liveBar: false });
    paintPills();
  }

  /* The bar sits on top of the message box, so it would cover the newest messages. While it is open the
     chat list gets that much room at the bottom and slides up with it (and back down when it closes),
     staying pinned to the newest message if it was there. */
  function chatList() { return document.querySelector('ol[data-list-id="chat-messages"]'); }
  function liftChat(h) {
    const list = chatList();
    if (!list) return;
    const px = Math.round(h ?? (bar ? bar.el.offsetHeight : 0));
    if (list.style.getPropertyValue('--nt-lift') === px + 'px') return;
    const sc = scrollerOf(list);
    const pinned = sc && sc.scrollHeight - sc.scrollTop - sc.clientHeight < 60;
    list.classList.toggle('nt-lift', px > 0);
    list.style.setProperty('--nt-lift', px + 'px');
    if (!pinned) return;
    const until = performance.now() + 360;
    const tick = () => { sc.scrollTop = sc.scrollHeight; if (performance.now() < until) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }

  function placeBar() {
    if (!bar) return;
    if (!bar.area.isConnected) {
      const area = areaOf(editorEl());
      if (!area) { bar.el.style.visibility = 'hidden'; return; }
      bar.ro.disconnect(); bar.area = area; bar.ro.observe(area);
      bar.src = null; liveNow();
    }
    const r = bar.area.getBoundingClientRect();
    if (!r.width) { bar.el.style.visibility = 'hidden'; return; }
    bar.el.style.visibility = '';
    bar.el.style.left = r.left + 'px';
    bar.el.style.width = r.width + 'px';
    bar.el.style.bottom = (innerHeight - r.top - 1) + 'px';
  }
  addEventListener('resize', placeBar);

  function paintBar(state) {
    if (!bar) return;
    const b = bar.el;
    b.querySelector('.nt-bar__lang span').textContent = ntLangName(S.writeLang);
    const t = b.querySelector('.nt-bar__text');
    const use = b.querySelector('.nt-use');
    b.dataset.busy = bar.busy ? '1' : '';
    if (state === 'swapped') {
      t.className = 'nt-bar__text nt-bar__text--done';
      t.innerHTML = `${CHECK}<span>Swapped to ${esc(ntLangName(S.writeLang))}</span><button class="nt-undo" type="button">Undo</button>`;
      use.disabled = true;
      return;
    }
    use.disabled = !bar.result;
    if (bar.error) { t.className = 'nt-bar__text nt-bar__text--err'; t.textContent = bar.error; return; }
    if (bar.result) { t.className = 'nt-bar__text'; t.innerHTML = reduced ? esc(bar.result) : words(bar.result); return; }
    if (bar.busy && bar.prev) { t.className = 'nt-bar__text nt-bar__text--stale'; t.textContent = bar.prev; return; }
    if (bar.busy) { t.className = 'nt-bar__text'; t.innerHTML = '<div class="nt-sk"><i style="width:62%"></i></div>'; return; }
    t.className = 'nt-bar__text nt-bar__text--empty';
    t.textContent = bar.same ? `Your message is already in ${ntLangName(S.writeLang)}.` : `Start typing. The ${ntLangName(S.writeLang)} version shows up here.`;
  }

  function liveNow() { if (bar) { clearTimeout(bar.timer); runLive(); } }
  function liveSoon() { if (bar) { clearTimeout(bar.timer); bar.timer = setTimeout(runLive, 550); } }

  async function runLive() {
    if (!bar) return;
    const src = draftText();
    const key = S.writeLang + '|' + src;
    if (key === bar.src && !bar.error) return;
    bar.src = key;
    const seq = ++bar.seq;
    bar.error = ''; bar.same = false;
    if (!worthIt(src)) { bar.result = null; bar.prev = ''; bar.busy = false; paintBar(); paintPills(); return; }
    bar.prev = bar.result || bar.prev || '';
    bar.result = null;
    bar.busy = true; paintBar(); paintPills();
    try {
      const res = await translate(src, S.writeLang);
      if (!bar || seq !== bar.seq) return;
      bar.result = res.same ? null : res.text;
      bar.same = !!res.same;
    } catch (err) {
      if (!bar || seq !== bar.seq) return;
      bar.result = null; bar.error = err.message;
    }
    bar.busy = false;
    paintBar(); paintPills();
  }

  function useResult() {
    if (!bar?.result || bar.src !== S.writeLang + '|' + draftText()) { liveNow(); return; }
    const before = draftText();
    const text = bar.result;
    replaceDraft(text);
    bar.result = null;
    bar.src = S.writeLang + '|' + text.trim();
    bar.same = true;
    paintBar('swapped');
    bar.el.querySelector('.nt-undo')?.addEventListener('click', () => {
      putText(before);
      if (bar) { bar.src = null; clearTimeout(bar.flash); setTimeout(liveNow, 60); }
    });
    clearTimeout(bar.flash);
    bar.flash = setTimeout(() => paintBar(), 4000);
  }

  document.addEventListener('input', (e) => { if (bar && e.target.closest?.('[data-slate-editor="true"]')) liveSoon(); }, true);
  document.addEventListener('keyup', (e) => { if (bar && e.target.closest?.('[data-slate-editor="true"]') && e.key.length > 1) liveSoon(); }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && menu) { e.stopPropagation(); e.preventDefault(); closeMenu(); return; }
    if (e.key !== 'Tab' || e.shiftKey || e.ctrlKey || e.altKey || !bar?.result) return;
    if (!e.target.closest?.('[data-slate-editor="true"]')) return;
    if (document.querySelector('[class*="autocomplete"] [role="option"], [class*="autocomplete"] [class*="option"]')) return;
    e.preventDefault(); e.stopPropagation();
    useResult();
  }, true);

  /* language menu above the bar's language button */
  let menu = null;
  function closeMenu() {
    if (!menu) return;
    const m = menu; menu = null;
    if (reduced) m.remove(); else { m.dataset.closing = '1'; setTimeout(() => m.remove(), 150); }
  }
  function toggleMenu() {
    if (menu) { closeMenu(); return; }
    if (!bar) return;
    const ch = channelId();
    menu = el('div', 'nt-menu', `
      <input class="nt-menu__search" type="text" placeholder="Search languages" aria-label="Search languages" spellcheck="false">
      <div class="nt-menu__list" role="listbox"></div>
      ${S.auto === 'all' ? '' : `<label class="nt-menu__row"><span><b>Auto-translate this channel</b><small>Messages here show in ${esc(ntLangName(S.readLang))}</small></span><input class="nt-sw" type="checkbox" ${S.autoChannels.includes(ch) ? 'checked' : ''}></label>`}`);
    document.body.appendChild(menu);
    const r = bar.el.querySelector('.nt-bar__lang').getBoundingClientRect();
    menu.style.left = Math.max(8, r.left - 4) + 'px';
    menu.style.bottom = (innerHeight - r.top + 8) + 'px';
    const list = menu.querySelector('.nt-menu__list');
    const input = menu.querySelector('.nt-menu__search');
    let hot = 0, items = [];
    const draw = () => {
      const n = input.value.trim().toLowerCase();
      items = NT_LANGS.filter(([c, name]) => !n || name.toLowerCase().includes(n) || c.toLowerCase().startsWith(n));
      hot = n ? 0 : Math.max(0, items.findIndex(([c]) => c === S.writeLang));
      list.innerHTML = items.length
        ? items.map(([c, name], i) => `<div class="nt-opt${i === hot ? ' hot' : ''}" role="option" data-c="${c}" aria-selected="${c === S.writeLang}"><span>${esc(name)}</span>${c === S.writeLang ? CHECK : `<small>${esc(shortCode(c))}</small>`}</div>`).join('')
        : '<div class="nt-menu__empty">No language matches</div>';
      list.querySelector('.hot')?.scrollIntoView({ block: 'nearest' });
    };
    const mark = () => list.querySelectorAll('.nt-opt').forEach((o, i) => o.classList.toggle('hot', i === hot));
    const pick = (c) => { S.writeLang = c; save({ writeLang: c }); closeMenu(); paintBar(); paintPills(); liveNow(); editorEl()?.focus(); };
    draw();
    input.focus();
    input.addEventListener('input', draw);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); hot = (hot + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; mark(); list.querySelectorAll('.nt-opt')[hot]?.scrollIntoView({ block: 'nearest' }); }
      else if (e.key === 'Enter') { e.preventDefault(); if (items[hot]) pick(items[hot][0]); }
    });
    list.addEventListener('click', (e) => { const o = e.target.closest('.nt-opt'); if (o) pick(o.dataset.c); });
    list.addEventListener('mousemove', (e) => { const o = e.target.closest('.nt-opt'); if (!o) return; const i = [...list.children].indexOf(o); if (i !== hot) { hot = i; mark(); } });
    menu.querySelector('.nt-sw')?.addEventListener('change', (e) => {
      const set = new Set(S.autoChannels);
      e.target.checked ? set.add(ch) : set.delete(ch);
      S.autoChannels = [...set];
      const patch = { autoChannels: S.autoChannels };
      if (e.target.checked && S.auto === 'off') { S.auto = 'channels'; patch.auto = 'channels'; }
      save(patch);
      if (e.target.checked) watchAll();
    });
  }
  document.addEventListener('pointerdown', (e) => { if (menu && !menu.contains(e.target) && !e.target.closest('.nt-bar__lang')) closeMenu(); }, true);

  /* writing into Discord's editor */
  /* Discord's editor copies the page selection into its own state on a ~100 ms delay. Pasting right
     after selecting put the translation after the old text, so: select everything, let the editor
     catch up, paste, then check the box holds only the new text and try again if it doesn't. */
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const flat = (t) => t.replace(/\s+/g, ' ').trim();
  async function putText(text) {
    const ed = editorEl();
    if (!ed) return false;
    const want = flat(text);
    const selectAll = () => {
      ed.focus();
      const range = document.createRange();
      range.selectNodeContents(ed);
      const sel = getSelection();
      sel.removeAllRanges(); sel.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    };
    for (let i = 0; i < 3; i++) {
      selectAll();
      await wait(140);
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      ed.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      await wait(70);
      if (flat(draftText()) === want) return true;
    }
    selectAll();
    await wait(140);
    document.execCommand('insertText', false, text);
    return true;
  }

  async function replaceDraft(text) {
    if (!(await putText(text))) toast('Could not find the message box.', null, true);
  }

  async function quickDraft() {
    if (bar?.result && bar.src === S.writeLang + '|' + draftText()) { useResult(); return; }
    const before = draftText();
    if (!before) { toast('Type a message first.'); return; }
    document.querySelectorAll('.nt-pill').forEach((p) => { p.dataset.busy = '1'; });
    try {
      const res = await translate(before, S.writeLang);
      if (res.same) { toast(`Already in ${ntLangName(S.writeLang)}`); return; }
      replaceDraft(res.text);
      if (bar) { bar.src = S.writeLang + '|' + res.text.trim(); bar.result = null; bar.same = true; paintBar(); }
      toast(`Swapped to ${ntLangName(S.writeLang)}`, { label: 'Undo', run: () => { putText(before); if (bar) { bar.src = null; setTimeout(liveNow, 60); } } });
    } catch (err) { toast(err.message, null, true); } finally { paintPills(); }
  }

  let toastEl = null;
  function toast(text, action, bad) {
    if (toastEl) toastEl.remove();
    const t = el('div', 'nt-toast' + (bad ? ' nt-toast--bad' : ''), `${bad ? '' : CHECK}<span>${esc(text)}</span>`);
    t.setAttribute('role', 'status');
    if (action) {
      const b = el('button', 'nt-undo', esc(action.label));
      b.type = 'button';
      b.addEventListener('click', () => { action.run(); hide(); });
      t.appendChild(b);
    }
    const area = areaOf(editorEl());
    if (area) { const r = area.getBoundingClientRect(); t.style.left = (r.left + r.width / 2) + 'px'; t.style.bottom = (innerHeight - r.top + (bar ? 64 : 12)) + 'px'; }
    document.body.appendChild(t);
    toastEl = t;
    const hide = () => { if (!t.isConnected) return; t.dataset.closing = '1'; setTimeout(() => t.remove(), 200); };
    setTimeout(hide, action ? 6000 : 3200);
  }

  /* ---------- settings ---------- */
  function save(patch) { if (alive()) chrome.storage.local.get('settings', ({ settings }) => chrome.storage.local.set({ settings: { ...NT_DEFAULTS, ...settings, ...patch } })); }

  let lastDisplay = null;
  function applySettings() {
    if (!S.enabled || !S.composer) { document.querySelectorAll('.nt-pill').forEach((n) => n.remove()); closeBar(false); }
    else if (S.liveBar && !bar) openBar(false);
    else if (!S.liveBar && bar) closeBar(false);
    if (bar) { paintBar(); liveSoon(); }
    paintPills();
    if (!S.enabled || !S.hoverButton) document.querySelectorAll('.nt-tbtn').forEach((n) => n.remove());
    if (!S.enabled) { document.querySelectorAll('.nt-tr').forEach((b) => b.previousElementSibling && removeBlock(b.previousElementSibling, false)); }
    // only redraw shown translations when the way they show changed (not when the bar opens or closes)
    if (S.display !== lastDisplay) {
      lastDisplay = S.display;
      document.querySelectorAll('.nt-tr[data-state="done"]').forEach((b) => {
        const c = b.previousElementSibling; const d = c && done.get(idOf(c));
        if (d && !d.result.same) renderDone(b, c, { ...d.result, instant: true });
      });
    }
    injectPill();
    watchAll();
  }

  /* ---------- watch the page ---------- */
  let queued = false;
  let lastChannel = channelId();
  const mo = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      if (!S.enabled) return;
      if (channelId() !== lastChannel) { lastChannel = channelId(); closeMenu(); }
      document.querySelectorAll('[class*="buttonsInner"]').forEach(injectToolbar);
      injectVoiceButtons();
      injectPill();
      if (S.composer && S.liveBar && !bar && editorEl()) openBar(false);
      placeBar();
      // A message whose text changed (edited) loses its old translation.
      document.querySelectorAll('.nt-tr').forEach((b) => {
        const c = b.previousElementSibling;
        if (!c || !c.id?.startsWith('message-content-')) { b.remove(); return; }
        const d = done.get(idOf(c));
        if (d && b.dataset.state === 'done' && messageText(c) !== d.src) { done.delete(idOf(c)); removeBlock(c, false); if (autoOn()) io.observe(c); }
      });
      if (autoOn()) document.querySelectorAll('li[id^="chat-messages-"]:not([data-nt-seen])').forEach((li) => { li.dataset.ntSeen = '1'; const c = contentOf(li); if (c) io.observe(c); });
    });
  });

  if (alive()) {
    chrome.storage.local.get('settings', ({ settings }) => {
      S = { ...NT_DEFAULTS, ...settings };
      mo.observe(document.body, { childList: true, subtree: true });
      applySettings();
    });
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area !== 'local' || !ch.settings) return;
      S = { ...NT_DEFAULTS, ...ch.settings.newValue };
      applySettings();
    });
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg?.type === 'nt:draft' && S.enabled) quickDraft();
      if (msg?.type === 'nt:panel') togglePanel();
      if (msg?.type === 'nt:media-progress') mediaJobs.get(msg.reqId)?.(msg.label, msg.p);
    });
    chrome.runtime.sendMessage({ type: 'nt:hello' }, () => void chrome.runtime.lastError);
  }
})();
