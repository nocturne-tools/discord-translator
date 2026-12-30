/* Nocturne Discord Translator popup: reads and writes settings in chrome.storage.local. */
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const CHEV = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M3 4.5 6 7.5 9 4.5"/></svg>';
  let S = { ...NT_DEFAULTS };

  const UI = { tab: localStorage.getItem('ntTab') || 'text' };
  const val = (k) => (k === 'tab' ? UI.tab : S[k]);
  function setTab(t) {
    UI.tab = t; localStorage.setItem('ntTab', t);
    $$('.pane').forEach((p) => { p.hidden = p.dataset.pane !== t; });
    paint();
  }
  const save = (patch) => { Object.assign(S, patch); chrome.storage.local.set({ settings: S }); paint(); };

  /* ---------- searchable language picker ---------- */
  function combo(box) {
    const key = box.dataset.key;
    box.innerHTML = `<button class="combo__btn" type="button" aria-haspopup="listbox" aria-expanded="false"><span></span>${CHEV}</button>`;
    const btn = $('.combo__btn', box);
    let menu = null, hot = 0, items = [];

    const close = () => { if (!menu) return; menu.remove(); menu = null; box.classList.remove('open'); btn.setAttribute('aria-expanded', 'false'); };
    const pick = (code) => { save({ [key]: code }); close(); btn.focus(); };
    const draw = (q) => {
      const list = $('.combo__list', menu);
      const n = q.trim().toLowerCase();
      items = NT_LANGS.filter(([c, name]) => !n || name.toLowerCase().includes(n) || c.toLowerCase().startsWith(n));
      hot = Math.max(0, items.findIndex(([c]) => c === S[key]));
      if (n) hot = 0;
      list.innerHTML = items.length
        ? items.map(([c, name], i) => `<div class="combo__opt${i === hot ? ' hot' : ''}" role="option" data-c="${c}" aria-selected="${c === S[key]}">${name}<small>${c}</small></div>`).join('')
        : '<div class="combo__empty">No language matches</div>';
      list.querySelector('.hot')?.scrollIntoView({ block: 'nearest' });
    };
    const move = (d) => {
      if (!items.length) return;
      hot = (hot + d + items.length) % items.length;
      $$('.combo__opt', menu).forEach((o, i) => o.classList.toggle('hot', i === hot));
      $$('.combo__opt', menu)[hot]?.scrollIntoView({ block: 'nearest' });
    };
    const open = () => {
      $$('.combo.open').forEach((c) => c !== box && c.dispatchEvent(new Event('nt-close')));
      menu = document.createElement('div');
      menu.className = 'combo__menu';
      menu.innerHTML = '<input class="combo__search" type="text" placeholder="Search languages" aria-label="Search languages"><div class="combo__list" role="listbox"></div>';
      box.appendChild(menu);
      box.classList.add('open');
      btn.setAttribute('aria-expanded', 'true');
      const r = box.getBoundingClientRect();
      if (innerHeight - r.bottom < 260 && r.top > 260) menu.classList.add('up');
      const input = $('.combo__search', menu);
      draw('');
      input.focus();
      input.addEventListener('input', () => draw(input.value));
      input.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
        else if (e.key === 'Enter') { e.preventDefault(); if (items[hot]) pick(items[hot][0]); }
        else if (e.key === 'Escape') { e.preventDefault(); close(); btn.focus(); }
      });
      menu.addEventListener('click', (e) => { const o = e.target.closest('.combo__opt'); if (o) pick(o.dataset.c); });
      menu.addEventListener('mousemove', (e) => {
        const o = e.target.closest('.combo__opt');
        if (!o) return;
        const i = $$('.combo__opt', menu).indexOf(o);
        if (i !== hot) { hot = i; $$('.combo__opt', menu).forEach((x, j) => x.classList.toggle('hot', j === hot)); }
      });
    };
    btn.addEventListener('click', () => (menu ? close() : open()));
    box.addEventListener('nt-close', close);
    document.addEventListener('pointerdown', (e) => { if (menu && !box.contains(e.target)) close(); });
    box.paint = () => { $('span', btn).textContent = ntLangName(S[key]); };
  }
  $$('.combo').forEach(combo);

  /* ---------- segmented controls ---------- */
  function placePill(seg) {
    const on = $('button[aria-checked="true"]', seg);
    const pill = $('.seg__pill', seg);
    if (!on) return;
    pill.style.width = on.offsetWidth + 'px';
    pill.style.translate = on.offsetLeft + 'px 0';
  }
  // re-measure when the layout settles (fonts, the in-page panel's width)
  const segRO = new ResizeObserver((entries) => entries.forEach((en) => { en.target.classList.add('no-anim'); placePill(en.target); requestAnimationFrame(() => en.target.classList.remove('no-anim')); }));
  $$('.seg').forEach((seg) => segRO.observe(seg));
  document.fonts?.ready.then(() => $$('.seg').forEach(placePill));
  $$('.seg').forEach((seg) => {
    const pickV = (v) => (seg.dataset.key === 'tab' ? setTab(v) : save({ [seg.dataset.key]: v }));
    seg.addEventListener('click', (e) => { const b = e.target.closest('button[data-v]'); if (b) pickV(b.dataset.v); });
    seg.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const bs = $$('button', seg);
      const i = bs.findIndex((b) => b.getAttribute('aria-checked') === 'true');
      const n = bs[(i + (e.key === 'ArrowRight' ? 1 : -1) + bs.length) % bs.length];
      pickV(n.dataset.v);
      n.focus();
    });
  });

  /* ---------- engine ---------- */
  $$('input[name="engine"]').forEach((r) => r.addEventListener('change', () => save({ engine: r.value })));
  const K = { deeplKey: '', geminiKey: '', groqKey: '' };
  $$('.kc').forEach((card) => {
    const k = card.dataset.k;
    const input = $('input', card), b = $('.btn', card);
    const go = async () => {
      const v = input.value.trim();
      await chrome.storage.local.set({ [k]: v });
      K[k] = v; hasKey = !!K.deeplKey;
      b.textContent = v ? 'Saved' : 'Removed'; b.classList.add('saved');
      setTimeout(() => { b.textContent = 'Save'; b.classList.remove('saved'); }, 1500);
      paint();
    };
    b.addEventListener('click', go);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  });
  function keyStatus() {
    $$('.kc').forEach((card) => {
      const on = !!K[card.dataset.k];
      const st = $('.kc-st', card);
      st.textContent = on ? 'Added' : 'Not added';
      st.classList.toggle('on', on);
    });
  }
  function mediaNote() {
    const img = S.imageBy === 'auto' ? (K.geminiKey ? 'Gemini' : 'this computer') : { local: 'this computer', gemini: 'Gemini' }[S.imageBy];
    const voice = S.voiceBy === 'auto' ? (K.groqKey ? 'Groq' : K.geminiKey ? 'Gemini' : 'this computer') : { local: 'this computer', groq: 'Groq', gemini: 'Gemini' }[S.voiceBy];
    const missing = [S.imageBy === 'gemini' || S.voiceBy === 'gemini' ? (!K.geminiKey && 'Gemini') : null, S.voiceBy === 'groq' && !K.groqKey ? 'Groq' : null].filter(Boolean);
    const n = $('#mediaNote');
    if (missing.length) { n.innerHTML = `<span class="warn">Add a ${missing.join(' and a ')} key in the Keys tab first.</span>`; return; }
    n.innerHTML = `<span>Images: ${img}. Voice: ${voice}.${!K.groqKey && !K.geminiKey ? ' A free key in the Keys tab makes both faster.' : ''}</span>`;
  }

  let hasKey = false;
  let device = { note: 'Text never leaves your computer. The first use downloads a language pack.', tag: ['Private', ''] };
  async function deviceStatus() {
    if (!('Translator' in self)) {
      const brave = !!navigator.brave;
      device = { note: `${brave ? 'Brave' : 'This browser'} has no on-device translator, so Google does the work. Use Chrome 138 or newer for on-device.`, tag: ['Not here', 'warn'], none: true };
      if (S.engine === 'device') save({ engine: 'auto' });
    } else {
      try {
        const a = await Translator.availability({ sourceLanguage: S.readLang === 'en' ? 'es' : 'en', targetLanguage: S.readLang });
        if (a === 'available') device = { note: 'Text never leaves your computer. Language pack is ready.', tag: ['Ready', 'ok'] };
        else if (a === 'unavailable') device = { note: `Chrome has no on-device model for ${ntLangName(S.readLang)} yet. Auto uses Google for it.`, tag: ['Not here', 'warn'] };
      } catch { /* keep the default text */ }
    }
    paint();
  }
  function engineNote() {
    const n = {
      auto: ['On-device when Chrome has the language, Google for the rest.', ['Default', 'ok']],
      device: [device.note, device.tag],
      google: ['Works for every language. Message text is sent to Google.', null],
      deepl: hasKey ? ['Most natural wording. Your key stays in this browser.', null] : ['Add your free DeepL key in the Keys tab. Until then Google translates.', ['No key', 'warn']],
    }[S.engine] || ['', null];
    if (S.engine === 'auto' && device.none) n[0] = 'Google translates here. This browser has no on-device translator.';
    const dev = $('input[name="engine"][value="device"]');
    dev.disabled = !!device.none;
    dev.closest('.eng').classList.toggle('is-na', !!device.none);
    dev.closest('.eng').title = device.none ? 'Not available in this browser' : '';
    const warn = n[1] && n[1][1] === 'warn';
    $('#engNote').innerHTML = `<span${warn ? ' class="warn"' : ''}>${n[0]}</span>`;
  }

  /* ---------- toggles ---------- */
  $('#enabled').addEventListener('change', (e) => save({ enabled: e.target.checked }));
  $$('.row .sw[data-key]').forEach((sw) => sw.addEventListener('change', () => save({ [sw.dataset.key]: sw.checked })));

  /* ---------- paint ---------- */
  function paint() {
    $('#enabled').checked = S.enabled;
    $('#body').classList.toggle('is-off', !S.enabled);
    const st = $('#status');
    st.textContent = S.enabled ? 'On for Discord' : 'Paused';
    st.classList.toggle('off', !S.enabled);
    $$('.combo').forEach((c) => c.paint());
    $$('.seg').forEach((seg) => {
      $$('button', seg).forEach((b) => { const on = b.dataset.v === val(seg.dataset.key); b.setAttribute('aria-checked', on); b.tabIndex = on ? 0 : -1; });
      placePill(seg);
    });
    const n = S.autoChannels.length;
    const an = $('#autoNote');
    an.hidden = S.auto !== 'channels';
    an.textContent = n ? `${n} channel${n === 1 ? '' : 's'} picked. Add or remove one from the pill in its message box.` : 'Pick a channel from the language pill in its message box.';
    $$('input[name="engine"]').forEach((r) => { r.checked = r.value === S.engine; });
    keyStatus();
    mediaNote();
    engineNote();
    $$('.row .sw[data-key]').forEach((sw) => { sw.checked = !!S[sw.dataset.key]; });
  }

  /* opened as the in-page panel on Discord: report the height and close on Escape */
  if (new URLSearchParams(location.search).has('panel')) {
    document.documentElement.classList.add('in-panel');
    // natural height = header + everything in the body + footer (the body itself scrolls when the window is short)
    const report = () => parent.postMessage({ ntPanelH: $('.p-head').offsetHeight + $('.tabs-wrap').offsetHeight + ($('.pane:not([hidden])')?.offsetHeight || 0) + 14 + $('.p-foot').offsetHeight + 2 }, '*');
    const ro = new ResizeObserver(report);
    [$('.p-head'), $('.p-foot'), $('.tabs-wrap'), ...$$('.pane')].forEach((n) => ro.observe(n));
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && !document.querySelector('.combo.open')) parent.postMessage({ ntPanelClose: true }, '*'); });
  }

  chrome.storage.local.get(['settings', 'stats', 'deeplKey', 'geminiKey', 'groqKey'], ({ settings, stats, ...keys }) => {
    S = { ...NT_DEFAULTS, ...settings };
    Object.keys(K).forEach((k) => { K[k] = keys[k] || ''; const i = $(`.kc[data-k="${k}"] input`); if (i) i.value = K[k]; });
    hasKey = !!K.deeplKey;
    $$('.pane').forEach((p) => { p.hidden = p.dataset.pane !== UI.tab; });
    $$('.seg').forEach((s) => s.classList.add('no-anim'));
    paint();
    requestAnimationFrame(() => $$('.seg').forEach((s) => s.classList.remove('no-anim')));
    const total = stats?.messages || 0;
    const el = $('#count');
    const t0 = performance.now();
    const step = (t) => { const k = Math.min(1, (t - t0) / 700); el.textContent = Math.round(total * (1 - (1 - k) ** 3)).toLocaleString('en-US'); if (k < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
    deviceStatus();
    // after twenty translations, ask once for a rating
    chrome.storage.local.get('ntRate', ({ ntRate }) => { if (total >= 20 && !ntRate?.asked) $('#rateAsk').hidden = false; });
  });

  /* The store this copy was installed from, so "Rate it" opens the right review page.
     After publishing, put the real listing URLs here if the defaults do not open the right page. */
  const STORES = {
    chrome: (id) => `https://chromewebstore.google.com/detail/${id}/reviews`,
    edge: (id) => `https://microsoftedge.microsoft.com/addons/detail/${id}`,
    firefox: (id) => `https://addons.mozilla.org/firefox/addon/${encodeURIComponent(id)}/reviews/`,
  };
  async function reviewUrl() {
    const id = chrome.runtime.id, ua = navigator.userAgent;
    let upd = '';
    try { upd = (await chrome.management.getSelf()).updateUrl || ''; } catch {}
    if (/Firefox\//.test(ua) || /mozilla/i.test(upd)) return STORES.firefox(id);
    if (/microsoft/i.test(upd) || (!upd && /Edg\//.test(ua))) return STORES.edge(id);
    return STORES.chrome(id); // Chrome, Brave, Opera and Vivaldi install from the Chrome Web Store
  }
  const rated = () => { $('#rateAsk').hidden = true; chrome.storage.local.set({ ntRate: { asked: true } }); };
  $$('[data-rate]').forEach((b) => b.addEventListener('click', async (e) => { e.preventDefault(); rated(); chrome.tabs.create({ url: await reviewUrl() }); }));
  $('#rateLater').addEventListener('click', rated);
})();
