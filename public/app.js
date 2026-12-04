/* RCI Market — one app for the tracker and the insights.
   Sections: Painel · Vender · Comprar · Mercado (visão geral, itens, runas, inflação, análise IA) · Config.
   A shared filter (period/day, item, category, slot, rune, price band, listing state) lives in the URL hash and is shown
   as chips; clicking a bar/point/row sets it and every chart and table of the view re-renders for it.
   The relay with the game tab is in relay.js (window.RCIRelay) and is only used through gameLink()/sendCmd(). */
(() => {
  'use strict';
  const R = window.RCIRelay;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const z = (v) => (v == null || isNaN(v) ? '–' : Math.round(v).toLocaleString('pt-BR'));
  const zs = (v) => (v == null || isNaN(v) ? '–' : Charts.short(v));
  const pct = (v, plus = true) => (v == null || !isFinite(v) ? '–' : (plus && v > 0 ? '+' : '') + Math.round(v * 100) + '%');
  const DAY = 864e5;
  const dt = (t) => (t ? new Date(t).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '–');
  const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const dayLabel = (k) => k.slice(8, 10) + '/' + k.slice(5, 7);
  const dayLong = (k) => new Date(k + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' });
  const dur = (ms) => {
    if (ms == null || !isFinite(ms) || ms < 0) return '–';
    const h = ms / 36e5;
    if (h < 1) return Math.max(1, Math.round(ms / 6e4)) + ' min';
    if (h < 48) return Math.round(h) + ' h';
    return (h / 24).toFixed(1).replace('.0', '').replace('.', ',') + ' d';
  };
  const ago = (t) => (t ? dur(Date.now() - t) + ' atrás' : 'nunca');
  const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const sum = (arr, f) => arr.reduce((s, x) => s + (f(x) || 0), 0);
  const CAT = { armas: 'Armas', armaduras: 'Armaduras', acessorios: 'Acessórios', cartas: 'Cartas', consumiveis: 'Consumíveis', materiais: 'Materiais', visuais: 'Visuais', outros: 'Outros' };
  const catName = (c) => CAT[c] || c || '–';
  const GEAR = ['armas', 'armaduras', 'acessorios'];
  const C1 = 'var(--s1)', C2 = 'var(--s2)', C3 = 'var(--s3)', C4 = 'var(--s4)';

  /* ---------------- data ---------------- */
  let S = null;            // /api/state
  let I = null;            // /api/insights (tape with slots, slot models, price index)
  let byId = new Map();    // itemId -> market row (ZENY)
  let MIN = 400000;        // "mínimo de mercado" (bag listMin)
  const cache = {};        // {key: {at, v}}
  const ui = { sell: new Set(), market: { q: '', offers: true, fav: false, deals: false, only: false, sort: 'vendas7Dias', asc: false, page: 0, metric: 'turnover' }, sim: { id: null, H: null, k: null, hold: null, custom: null }, brief: { id: null, text: null, busy: false, error: null } };
  let offline = false;

  async function api(path, body) {
    let r;
    try { r = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' }); }
    catch (e) { setOffline(true); throw new Error('Servidor offline'); }
    if (offline) setOffline(false);
    if (!r.ok) throw new Error(path + ' → HTTP ' + r.status);
    return r.json();
  }
  async function cached(key, ms, fn) {
    const c = cache[key];
    if (c && Date.now() - c.at < ms) return c.v;
    const v = await fn(); cache[key] = { at: Date.now(), v }; return v;
  }
  const drop = (...keys) => keys.forEach((k) => delete cache[k]);

  let retryT = null;
  function setOffline(on) {
    offline = on;
    const b = $('#offline');
    b.hidden = !on || !S;
    if (on && S) b.innerHTML = `<b>● Servidor offline</b><span>Mostrando os últimos dados carregados (${dt(lastLoadAt)}). Tentando reconectar…</span><span class="grow"></span><button class="btn sm" id="off-retry">tentar agora</button>`;
    const rb = $('#off-retry'); if (rb) rb.onclick = () => load().catch(() => {});
    clearTimeout(retryT);
    if (on) retryT = setTimeout(() => load().catch(() => {}), 8000);
    paintHeader();
  }

  let lastLoadAt = 0, loadingNow = null;
  async function load() {
    if (loadingNow) return loadingNow;
    loadingNow = (async () => {
      try {
        const [st, ins, deals] = await Promise.all([api('/api/state'), api('/api/insights').catch(() => null), api('/api/deals').catch(() => null)]);
        S = st; if (ins) I = ins; if (deals) cache.deals = { at: Date.now(), v: deals };
        MIN = (I && I.cfg && I.cfg.listMin) || S.settings?.bag?.listMin || 400000;
        byId = new Map();
        for (const it of S.items) if (it.moeda === 'ZENY' || !byId.has(it.itemId)) byId.set(it.itemId, it);
        lastLoadAt = Date.now();
        resumeQueue();
        paintHeader();
        // don't wipe what the user is typing (a price, a search): re-render when the field loses focus
        const ae = document.activeElement;
        if (ae && $('#main').contains(ae) && /^(INPUT|SELECT|TEXTAREA)$/.test(ae.tagName) && ae.type !== 'checkbox') ae.addEventListener('blur', () => setTimeout(render, 0), { once: true });
        else render();
        R.start(() => S);
      } finally { loadingNow = null; }
    })();
    return loadingNow;
  }

  /* ---------------- filters + routing ---------------- */
  const FKEYS = ['p', 'd', 'item', 'cat', 'slot', 'rune', 'band', 'st'];
  const F = { p: '30' };
  const route = { view: 'painel', sub: null, i: null };
  const VIEWS = { painel: 'Painel', piloto: 'Piloto', vender: 'Vender', comprar: 'Comprar', avaliar: 'Avaliar', mercado: 'Mercado', config: 'Config' };
  const SUBS = { geral: 'Visão geral', itens: 'Itens', runas: 'Runas e slots', inflacao: 'Inflação', ia: 'Análise IA' };
  // which filters change each view (the others stay as chips, dimmed)
  const APPLIES = {
    painel: ['p', 'd', 'item', 'cat'], piloto: [], avaliar: [], vender: ['item', 'cat', 'st'], comprar: ['p', 'd', 'item', 'cat'],
    'mercado/geral': ['p', 'd', 'item', 'cat', 'band'], 'mercado/itens': ['item', 'cat'], 'mercado/runas': ['p', 'd', 'item', 'slot', 'rune', 'band'],
    'mercado/inflacao': ['d'], 'mercado/ia': [], config: [],
  };
  const vkey = () => route.view + (route.view === 'mercado' ? '/' + (route.sub || 'geral') : '');
  const applies = (k) => (APPLIES[vkey()] || []).includes(k);
  function parseHash() {
    const h = location.hash.replace(/^#\/?/, '');
    const [path, q = ''] = h.split('?');
    const [v, s] = path.split('/');
    route.view = VIEWS[v] ? v : 'painel';
    route.sub = route.view === 'mercado' ? (SUBS[s] ? s : 'geral') : null;
    const u = new URLSearchParams(q);
    for (const k of FKEYS) F[k] = u.get(k) || null;
    if (!['7', '14', '30', '90', 'all'].includes(F.p)) F.p = '30';
    route.i = u.get('i');
  }
  function hashFor({ view = route.view, sub = route.sub, f = F, i = route.i } = {}) {
    const u = new URLSearchParams();
    for (const k of FKEYS) if (f[k] != null && f[k] !== '' && !(k === 'p' && f[k] === '30')) u.set(k, f[k]);
    if (i) u.set('i', i);
    const q = u.toString();
    return '#/' + view + (view === 'mercado' && sub ? '/' + sub : '') + (q ? '?' + q.replace(/\+/g, '%20') : '');
  }
  const goHash = (h) => { if (location.hash !== h) location.hash = h; else onHash(); };
  function setF(k, v, toggle = true) {
    const f = { ...F };
    v = v == null ? null : String(v);
    f[k] = toggle && f[k] === v ? null : v;
    if (k === 'p') f.d = null;
    if (k === 'slot') f.rune = null;
    goHash(hashFor({ f }));
  }
  function clearF() { const f = { p: F.p }; goHash(hashFor({ f })); }
  function go(view, sub, patch, keep = true) {
    const f = keep ? { ...F, ...(patch || {}) } : { p: F.p, ...(patch || {}) };
    goHash(hashFor({ view, sub: sub || (view === 'mercado' ? route.sub || 'geral' : null), f, i: null }));
  }
  // period helpers
  const periodDays = () => (F.p === 'all' ? Infinity : Number(F.p));
  const inPeriod = (t) => (t == null ? false : F.d ? dayKey(t) === F.d : periodDays() === Infinity || t >= Date.now() - periodDays() * DAY);
  const inRange = (t) => (t == null ? false : periodDays() === Infinity || t >= Date.now() - periodDays() * DAY);   // ignores the day filter (for day charts)
  function dayList(firstT) {
    const n = periodDays() === Infinity ? Math.min(120, Math.max(7, Math.ceil((Date.now() - (firstT || Date.now() - 30 * DAY)) / DAY) + 1)) : periodDays();
    const out = []; for (let i = n - 1; i >= 0; i--) out.push(dayKey(Date.now() - i * DAY)); return out;
  }
  const periodText = () => (F.d ? dayLong(F.d) : F.p === 'all' ? 'todo o histórico' : `últimos ${F.p} dias`);
  const catOf = (id, fallback) => byId.get(Number(id))?.categoria || fallback || null;
  const nameOf = (id) => byId.get(Number(id))?.nome || (I?.items || []).find((x) => String(x.id) === String(id))?.nome || '#' + id;
  const itemOk = (id, cat) => (!F.item || String(id) === String(F.item)) && (!F.cat || (cat || catOf(id)) === F.cat);
  const BANDS = () => [{ label: '< 100k', lo: 0, hi: 1e5 }, { label: '100k–' + zs(MIN), lo: 1e5, hi: MIN }, { label: zs(MIN) + '–1M', lo: MIN, hi: 1e6 }, { label: '1–3M', lo: 1e6, hi: 3e6 }, { label: '3M+', lo: 3e6, hi: Infinity }];
  const bandOf = (v) => BANDS().findIndex((b) => v >= b.lo && v < b.hi);
  const ST_NAME = { undercut: 'superado', best: 'mais barato', alone: 'único similar', nodata: 'sem dados' };
  // runeKey keeps "variável" (the model has both "conjuração" and "conjuração variável"); normRune drops it (the
  // insights tape already does), so a key from either side can be compared with normRune
  const runeKey = (s) => String((s && (s.texto || s.nome)) || s || '').replace(/[+\-−]?\s*\d+([.,]\d+)?\s*%?/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const runeMatch = (o, k) => runeKey(o) === k || normRune(o) === k;
  const normRune = (s) => String((s && (s.texto || s.nome)) || s || '').replace(/\s*variável/i, '').replace(/[+\-−]?\s*\d+([.,]\d+)?\s*%?/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const cap = (s) => String(s || '').replace(/^./, (c) => c.toUpperCase());

  function chipLabel(k) {
    const v = F[k];
    if (k === 'd') return ['Dia', dayLong(v)];
    if (k === 'item') return ['Item', nameOf(v)];
    if (k === 'cat') return ['Categoria', catName(v)];
    if (k === 'slot') return ['Slot', v];
    if (k === 'rune') return ['Runa', cap(v)];
    if (k === 'band') return ['Faixa', BANDS()[+v]?.label || v];
    if (k === 'st') return ['Situação', ST_NAME[v] || v];
    return [k, v];
  }
  function paintFilterBar() {
    const box = $('#fbar-in');
    const keys = FKEYS.filter((k) => k !== 'p' && F[k] != null);
    const pOn = applies('p') || applies('d');
    box.innerHTML = `
      <div class="seg" role="group" aria-label="Período" title="${pOn ? 'Período' : 'O período não muda esta vista'}">
        ${[['7', '7d'], ['14', '14d'], ['30', '30d'], ['90', '90d'], ['all', 'Tudo']].map(([v, l]) => `<button data-period="${v}" class="${F.p === v && !F.d ? 'on' : ''} ${pOn ? '' : 'na'}" aria-pressed="${F.p === v && !F.d}">${l}</button>`).join('')}
      </div>
      <div class="chips" aria-label="Filtros ativos">
        ${keys.map((k) => { const [lk, lv] = chipLabel(k); const na = !applies(k); return `<span class="fchip ${na ? 'na' : ''}" title="${na ? 'Este filtro não muda esta vista' : ''}"><span class="k">${lk}</span><b>${esc(lv)}</b>${k === 'item' ? `<button data-open-item="${esc(F.item)}" title="ver detalhes do item" aria-label="detalhes do item">↗</button>` : ''}<button data-unset="${k}" aria-label="remover filtro ${lk}">✕</button></span>`; }).join('')}
        ${keys.length ? `<button class="linkbtn" id="f-clear">Limpar filtros</button>` : `<span class="fhint">Clique numa barra, ponto ou linha para filtrar.</span>`}
      </div>
      <div class="search">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
        <input id="gsearch" type="search" placeholder="Buscar item…  ( / )" autocomplete="off" aria-label="Buscar item" value="${esc(ui.gq || '')}">
        <div class="sugg" id="gsugg" hidden role="listbox"></div>
      </div>`;
    $$('[data-period]', box).forEach((b) => (b.onclick = () => { const f = { ...F, p: b.dataset.period, d: null }; goHash(hashFor({ f })); }));
    $$('[data-unset]', box).forEach((b) => (b.onclick = () => setF(b.dataset.unset, null, false)));
    const cl = $('#f-clear', box); if (cl) cl.onclick = clearF;
    bindSearch();
  }
  function bindSearch() {
    const inp = $('#gsearch'), sg = $('#gsugg');
    let sel = 0, list = [];
    const paint = () => {
      const q = inp.value.trim().toLowerCase(); ui.gq = inp.value;
      if (!q) { sg.hidden = true; return; }
      list = [...byId.values()].filter((r) => String(r.nome).toLowerCase().includes(q) || String(r.itemId) === q)
        .sort((a, b) => (String(a.nome).toLowerCase().startsWith(q) ? 0 : 1) - (String(b.nome).toLowerCase().startsWith(q) ? 0 : 1) || (b.vendas7Dias || 0) - (a.vendas7Dias || 0)).slice(0, 12);
      sel = Math.min(sel, Math.max(0, list.length - 1));
      sg.innerHTML = list.length ? list.map((r, i) => `<button role="option" class="${i === sel ? 'on' : ''}" data-pick="${r.itemId}">${icon(r.icone)}<span>${esc(r.nome)}</span><span class="m">${catName(r.categoria)} · ${r.vendas7Dias ?? 0}/7d</span></button>`).join('') : '<div class="empty">Nenhum item.</div>';
      sg.hidden = false;
      $$('[data-pick]', sg).forEach((b) => (b.onmousedown = (e) => { e.preventDefault(); pick(b.dataset.pick); }));
    };
    const pick = (id) => { sg.hidden = true; inp.value = ''; ui.gq = ''; openItem(id); };
    inp.oninput = () => { sel = 0; paint(); };
    inp.onfocus = paint;
    inp.onblur = () => setTimeout(() => (sg.hidden = true), 120);
    inp.onkeydown = (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(list.length - 1, sel + 1); paint(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); paint(); }
      else if (e.key === 'Enter' && list[sel]) { e.preventDefault(); pick(list[sel].itemId); }
      else if (e.key === 'Escape') { inp.value = ''; ui.gq = ''; sg.hidden = true; inp.blur(); }
    };
  }

  /* ---------------- header ---------------- */
  const ICONS = {
    painel: '<path d="M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z"/>',
    piloto: '<rect x="4" y="8" width="16" height="12" rx="3"/><path d="M12 8V4M9 13h.01M15 13h.01M9 17h6"/><circle cx="12" cy="3.5" r="1"/>',
    vender: '<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.5"/>',
    comprar: '<path d="M3 4h2l2.4 11h11L21 7H6.2"/><circle cx="9" cy="19.5" r="1.5"/><circle cx="17" cy="19.5" r="1.5"/>',
    avaliar: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M20 20l-4.8-4.8M8 10.5h5M10.5 8v5"/>',
    mercado: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    config: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  };
  function badges() {
    if (!S) return {};
    const nudges = new Set((S.queue || []).filter((q) => q.action === 'cleanup').map((q) => q.id));
    const under = S.listings.filter((l) => l.status === 'ATIVA' && !nudges.has(l.id)).map(analyzeListing).filter((a) => a.state === 'undercut').length;
    const dl = cache.deals?.v?.list || [];
    const mine = new Set((S.trades || []).map((t) => t.listingId));
    const deals = dl.filter((d) => d.status === 'aberta' && Date.now() - d.at < 6 * 36e5 && !mine.has(d.id)).length;
    return { vender: under ? { n: under, t: `${under} anúncio(s) superado(s)` } : null, comprar: deals ? { n: deals, t: `${deals} oferta(s) aberta(s) do scanner`, hot: true } : null };
  }
  function paintHeader() {
    const b = badges();
    $('#nav').innerHTML = Object.entries(VIEWS).map(([k, l]) => `<a href="${k === route.view ? location.hash || '#/' + k : hashFor({ view: k, sub: k === 'mercado' ? 'geral' : null, i: null })}" class="${route.view === k ? 'on' : ''}" ${route.view === k ? 'aria-current="page"' : ''} title="${l}">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[k]}</svg><span class="lb">${l}</span>${b[k] ? `<span class="badge ${b[k].hot ? 'hot' : ''}" title="${esc(b[k].t)}">${b[k].n}</span>` : ''}</a>`).join('');
    const ls = $('#lastsync');
    const last = S ? (S.syncs.at(-1)?.at || S.scans.at(-1)?.at) : null;
    const stale = last && Date.now() - last > 30 * 36e5;
    ls.innerHTML = offline ? '<span class="dot bad"></span><span class="lb">servidor offline</span>' : last ? `<span class="dot ${stale ? 'warn' : 'good'}"></span><span class="lb">sync ${ago(last)}</span>` : '<span class="dot warn"></span><span class="lb">nenhum sync</span>';
    ls.title = last ? 'Último sync com o jogo: ' + dt(last) + (stale ? ' — sincronize hoje' : '') : 'Nenhum sync ainda';
    const lp = $('#linkpill'), link = R.gameLink();
    lp.innerHTML = `<span class="dot ${link ? 'good' + (R.pendingCount() ? ' pulse' : '') : R.active() ? 'warn' : ''}"></span><span class="lb">${link ? (R.pendingCount() ? 'jogo · executando' : 'ligado ao jogo') : 'sem ligação'}</span>`;
    lp.title = link ? 'Esta aba é o relay da aba do jogo (aberta pelo RCI Sync). ' + (R.title() || '') : 'Comandos (reprecificar, comprar…) só funcionam quando o painel é aberto pelo botão RCI Sync na aba do jogo.';
  }

  /* ---------------- domain: listings, pricing, sales (same rules as before) ---------------- */
  const icon = (u) => (u ? `<img src="${esc(u)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<img alt="">');
  function cardsText(c) {
    if (!Array.isArray(c) || !c.length) return '';
    const names = c.map((x) => (x && typeof x === 'object' ? x.nome || x.name || (x.itemId ? '#' + x.itemId : '') : x ? '#' + x : '')).filter(Boolean);
    return names.length ? '[' + names.join(', ') + ']' : '';
  }
  const sameCards = (a, b) => JSON.stringify((a || []).filter(Boolean)) === JSON.stringify((b || []).filter(Boolean));
  const unitOf = (a) => a.precoMinor / Math.max(1, a.qtd ?? a.quantidade ?? 1);
  const optType = (o) => String((o && (o.texto || o.nome)) || o || '').replace(/[+\-−]?\s*\d+([.,]\d+)?\s*%?/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const optKey = (opcoes) => (opcoes || []).map(optType).filter(Boolean).sort().join(' | ');
  const optVal = (o) => { const m = String((o && (o.texto || o.nome)) || o || '').match(/(\d+(?:[.,]\d+)?)/); return m ? Number(m[1].replace(',', '.')) : 0; };
  const atLeastAsGood = (a, mine) => {
    if (optKey(a) !== optKey(mine)) return false;
    const best = (list) => { const m = {}; for (const o of list || []) { const t = optType(o); m[t] = Math.max(m[t] || 0, optVal(o)); } return m; };
    const x = best(a), y = best(mine);
    return Object.keys(y).every((k) => (x[k] || 0) >= y[k]);
  };
  const optText = (opcoes) => (opcoes || []).map((o) => (o && (o.texto || o.nome)) || '').filter(Boolean).join(', ');
  const hasExtras = (x) => (x.opcoes && x.opcoes.length) || (x.cartas && x.cartas.filter(Boolean).length);

  let ownIdsCache = null, ownIdsOf = null;
  const ownIds = () => { if (ownIdsOf !== S.listings) { ownIdsOf = S.listings; ownIdsCache = new Set((S.listings || []).map((l) => l.id)); } return ownIdsCache; };
  function analyzeListing(L) {
    const myUnit = L.precoMinor / Math.max(1, L.quantidade || 1);
    const det = S.details[`${L.itemId}|${L.refino || 0}`] || null;
    const row = byId.get(L.itemId);
    const out = { L, myUnit, det, row, avg7: row?.media7DiasMinor ?? null, vendas7d: row?.vendas7Dias ?? null, last: det?.ficha?.ultimoPrecoMinor ?? null, age: Date.now() - (L.criadaEm || L.firstSeen) };
    if (!det) { out.state = 'nodata'; return out; }
    const ref = L.refino || 0;
    const bought = new Set((S.trades || []).map((t) => t.listingId));
    const ours = ownIds();
    let pool = (det.anuncios || []).filter((a) => !a.minha && a.id !== L.id && !bought.has(a.id) && !ours.has(a.id) && (a.status || 'ATIVA') === 'ATIVA' && (a.refino || 0) === ref);
    if (!pool.length && det.vendedores?.length && !hasExtras(L)) pool = det.vendedores.map((v) => ({ precoMinor: v.precoUnitarioMinor * v.quantidade, qtd: v.quantidade }));
    const similar = pool.filter((a) => sameCards(a.cartas, L.cartas) && atLeastAsGood(a.opcoes, L.opcoes));
    const plain = pool.filter((a) => !hasExtras(a)), runed = pool.filter((a) => hasExtras(a));
    const minU = (arr) => (arr.length ? Math.min(...arr.map(unitOf)) : null);
    out.competitors = pool.length; out.similarCount = similar.length;
    out.lowestOther = minU(pool); out.lowestPlain = minU(plain); out.lowestRuned = minU(runed); out.lowestSimilar = minU(similar);
    out.cheaper = similar.filter((a) => unitOf(a) < myUnit);
    out.rank = out.cheaper.length + 1;
    out.vsAvg = out.avg7 ? (myUnit - out.avg7) / out.avg7 : null;
    out.gap = out.lowestSimilar ? (myUnit - out.lowestSimilar) / out.lowestSimilar : null;
    out.state = out.lowestSimilar == null ? 'alone' : myUnit <= out.lowestSimilar ? 'best' : 'undercut';
    out.suggest = out.state === 'undercut' && out.lowestSimilar > 1 ? Math.max(1, Math.floor(out.lowestSimilar) - 1) : null;
    return out;
  }
  /* pricing engine: h(p) = h0 · (p/F)^(-k); P(sell in H) = 1 − e^(−hH); suggested = highest p with P ≥ target, floor 60% of fair */
  const FEE = 0.95;
  const patience = () => Number(localStorage.rciPatience || 7);
  const holdPref = () => Number(localStorage.rciHold || 0.8);
  const targetP = () => Number(localStorage.rciTarget || 0.7);
  function niceDown(p) {
    if (p < 100) return Math.max(1, Math.floor(p));
    const step = Math.pow(10, Math.floor(Math.log10(p)) - 2);
    return Math.floor(p / step) * step - (p >= 1000 ? 1 : 0);
  }
  function targetPrice(pts, F0, q) {
    const ok = pts.filter((x) => x.P >= q);
    let t = ok.length ? ok.reduce((a, b) => (b.p > a.p ? b : a)) : null;
    const floor = pts.reduce((a, b) => (Math.abs(b.p - 0.6 * F0) < Math.abs(a.p - 0.6 * F0) ? b : a));
    if (!t || t.p < floor.p) t = { ...floor, floored: true };
    return t;
  }
  function simCurve({ F: F0, h0, k, H, S: Sx, comp = 0.3, hold = 0.8, q = targetP() }) {
    k = Math.max(1.2, k || 2.5);
    const lo = Math.max(1, Math.min(F0, Sx || F0) * 0.3), hi = F0 * 4;
    const pts = [];
    for (let i = 0; i <= 120; i++) {
      const p = lo * Math.pow(hi / lo, i / 120);
      let h = h0 * Math.pow(p / F0, -k);
      if (Sx != null && p > Sx) h *= comp;
      const P = 1 - Math.exp(-h * H);
      pts.push({ p, h, P, days: 1 / h, ev: FEE * p * P + (1 - P) * hold * FEE * F0, sold: FEE * p * P });
    }
    const best = pts.reduce((a, b) => (b.ev > a.ev ? b : a));
    return { pts, best, k, target: targetPrice(pts, F0, q) };
  }
  const evalAt = ({ F: F0, h0, k, H, S: Sx, comp = 0.3, hold = 0.8 }, p) => { k = Math.max(1.2, k || 2.5); let h = h0 * Math.pow(p / F0, -k); if (Sx != null && p > Sx) h *= comp; const P = 1 - Math.exp(-h * H); return { p, h, P, days: 1 / h, ev: FEE * p * P + (1 - P) * hold * FEE * F0, sold: FEE * p * P }; };
  function pricingInputs(a) {
    const fm = S.fair?.[a.L.id];
    const row = a.row || {};
    const h0 = Math.max(0.002, (row.vendas7Dias || 0) / 7 / Math.max(1, row.anuncios || 1));
    const gear = !!fm;
    const F0 = gear ? fm.value : (a.avg7 || a.last || a.lowestOther || a.myUnit);
    const sub = fm?.subs?.find((x) => !x.sameItem);
    const comp = [gear ? a.lowestSimilar : a.lowestOther, sub?.adj].filter((x) => x != null);
    return { F: F0, h0, k: S.sim?.k || 2.5, H: patience(), hold: holdPref(), S: comp.length ? Math.min(...comp) : null, gear, fm, sub };
  }
  function suggest(a) {
    const inp = pricingInputs(a);
    if (!inp.F) return null;
    const c = simCurve(inp);
    let price = niceDown(c.target.p), floored = !!c.target.floored;
    // gear never gets a suggestion under your market minimum (Config → mínimo de mercado), unless it is already there
    // no sale or listing of this item with these runes: the model alone is weak evidence (it undervalues high rolls),
    // so never suggest more than a 30% cut from it
    if (inp.fm?.modelOnly && price < a.myUnit * 0.7) { price = niceDown(a.myUnit * 0.7); floored = true; }
    if (inp.gear && price < MIN && a.myUnit >= MIN) { price = MIN; floored = true; }
    return { price, now: evalAt(inp, a.myUnit), at: evalAt(inp, price), inp, floored };
  }
  function stateChip(a) {
    if (a.state === 'nodata') return '<span class="chip">? sem dados</span>';
    if (a.state === 'alone') return '<span class="chip good" title="Nenhum outro anúncio com o mesmo refino e as mesmas runas">◆ único similar</span>';
    if (a.state === 'best') return '<span class="chip good">✓ mais barato</span>';
    return `<span class="chip bad">▼ ${a.cheaper.length} similar${a.cheaper.length > 1 ? 'es' : ''} mais barato${a.cheaper.length > 1 ? 's' : ''}</span>`;
  }
  function salesRows() {
    const lst = new Map(S.listings.map((l) => [l.id, l]));
    return S.events.filter((e) => e.tipo === 'VENDA').map((e) => {
      const l = lst.get(e.listagemId);
      const nome = l?.nome || String(e.resumo || '').replace(/^Vendido:\s*/i, '');
      const row = l ? byId.get(l.itemId) : null;
      const gross = l?.precoMinor ?? null;
      return { e, l, acct: e.acct || l?.acct || 'main', nome, at: e.em, net: e.valorMinor, gross, fee: gross != null ? gross - e.valorMinor : null, qty: l?.quantidade || 1,
        unit: gross != null ? gross / (l?.quantidade || 1) : null, tts: l?.criadaEm ? e.em - l.criadaEm : null, avg7: row?.media7DiasMinor ?? null, icone: l?.icone || row?.icone, itemId: l?.itemId ?? row?.itemId, cat: l?.categoria || row?.categoria || null };
    }).sort((a, b) => b.at - a.at);
  }
  /* rows that show a runed item register it here, so opening the item panel from that row compares against its runes */
  const refs = new Map();
  function refKey(L, id) {
    const unit = L.unit ?? L.price ?? (L.precoMinor != null ? L.precoMinor / Math.max(1, L.quantidade || L.qtd || 1) : null) ?? L.buyPrice ?? null;
    const k = `${id}|${L.refino || 0}|${optText(L.opcoes)}|${Math.round(unit || 0)}`;
    if (!refs.has(k)) { if (refs.size > 3000) refs.clear(); refs.set(k, { itemId: String(id), refino: L.refino || 0, opcoes: L.opcoes || [], unit }); }
    return esc(k);
  }
  /* ---------- two accounts: every listing / sale / position carries acct ('main' | 'alt') ---------- */
  const hasAlt = () => !!(S.accounts && S.accounts.alt);
  const acctOf = (x) => (x && x.acct === 'alt' ? 'alt' : 'main');
  const acctName = (a) => (a === 'alt' ? 'Conta 2' + (S.accounts?.alt?.nome ? ' · ' + S.accounts.alt.nome : '') : 'Principal' + (S.accounts?.main?.nome ? ' · ' + S.accounts.main.nome : ''));
  const acctTag = (x) => (hasAlt() && x && x.acct ? `<span class="acct a-${acctOf(x)}" title="${esc(acctName(acctOf(x)))}">${acctOf(x) === 'alt' ? 'Conta 2' : 'Principal'}</span>` : '');
  try { ui.acct = localStorage.rciAcct || 'all'; } catch (e) { ui.acct = 'all'; }
  const acctOk = (x) => !hasAlt() || ui.acct === 'all' || acctOf(x) === ui.acct;
  const acctSeg = () => (hasAlt() ? `<div class="seg" role="group" aria-label="Conta">${[['all', 'Todas'], ['main', 'Principal'], ['alt', 'Conta 2']].map(([k, t]) => `<button data-acctf="${k}" class="${ui.acct === k ? 'on' : ''}">${t}</button>`).join('')}</div>` : '');
  const bindAcct = (root) => root.querySelectorAll('[data-acctf]').forEach((b) => (b.onclick = () => { ui.acct = b.dataset.acctf; try { localStorage.rciAcct = ui.acct; } catch (e) {} render(); }));
  // capital per account: open positions (cost), what is listed (asking prices), and conta 2's zeny
  function capitalByAcct() {
    const out = { main: { pos: 0, n: 0, listed: 0, nl: 0 }, alt: { pos: 0, n: 0, listed: 0, nl: 0 } };
    for (const t of S.trades || []) if (!['vendido', 'cancelado', 'falhou'].includes(t.status)) { const o = out[acctOf(t)]; o.pos += t.buyPrice || 0; o.n++; }
    for (const l of S.listings || []) if (l.status === 'ATIVA') { const o = out[acctOf(l)]; o.listed += l.precoMinor || 0; o.nl++; }
    return out;
  }
  const capitalTiles = () => {
    if (!hasAlt()) return '';
    const c = capitalByAcct(), a = S.accounts.alt || {};
    const one = (k, o, extra) => tile(esc(acctName(k)), `${zs(o.pos)} <small class="muted">em ${o.n} posições</small>`, `${o.nl} anúncios · ${zs(o.listed)} anunciados${extra || ''}`, 'acct-tile a-' + k);
    return one('main', c.main) + one('alt', c.alt, a.zeny != null ? ` · zeny ${zs(a.zeny)}` : '');
  };
  function itemCell(nome, ic, L, id) {
    const sub = [];
    if (L && L.refino) sub.push('+' + L.refino);
    if (L && L.quantidade > 1) sub.push('x' + L.quantidade);
    const c = L && cardsText(L.cartas); if (c) sub.push(esc(c));
    const o = L && optText(L.opcoes); if (o) sub.push(esc(o));
    const link = id != null && id !== '';
    const rk = L && (L.opcoes || []).length ? refKey(L, id ?? L.itemId) : null;
    return `<div class="item ${link ? 'itemlink' : ''}" ${link ? `data-item="${esc(id)}" title="ver detalhes"` : ''}${rk ? ` data-ref="${rk}"` : ''}>${icon(ic)}<div><div class="nm">${esc(nome)}${acctTag(L)}</div>${sub.length ? `<div class="sub">${sub.join(' · ')}</div>` : ''}</div></div>`;
  }
  const tile = (k, v, s = '', cls = '') => `<div class="tile ${cls}"><div class="k">${k}</div><div class="v">${v}</div>${s ? `<div class="s">${s}</div>` : ''}</div>`;
  const card = (title, hint, body, { act = '', id = '', cls = '' } = {}) => `<div class="card ${cls}" ${id ? `id="${id}"` : ''}><div class="card-h"><div><h3>${title}</h3>${hint ? `<div class="hint">${hint}</div>` : ''}</div>${act ? `<div class="act">${act}</div>` : ''}</div>${body}</div>`;
  const skel = (h = 180) => `<div class="skel" style="height:${h}px"></div>`;
  const filtNote = () => { const ks = FKEYS.filter((k) => k !== 'p' && F[k] != null && applies(k)); return ks.length ? ' · filtrado' : ''; };
  function spark(vals, w = 120, h = 30) {
    if (vals.length < 2) return '';
    const max = Math.max(...vals, 1), step = w / (vals.length - 1);
    const pts = vals.map((v, i) => `${(i * step).toFixed(1)},${(h - 2 - (v / max) * (h - 4)).toFixed(1)}`);
    const [lx, ly] = pts.at(-1).split(',');
    return `<svg class="spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><path d="M${pts.join(' L')}" fill="none" stroke="var(--muted)" stroke-width="1.5" stroke-linejoin="round"/><circle cx="${lx}" cy="${ly}" r="3" fill="var(--accent)"/></svg>`;
  }
  const delta = (cur, prev, goodUp = true) => {
    if (prev == null || !(prev > 0) || cur == null) return '';
    const d = (cur - prev) / prev; if (!isFinite(d)) return '';
    const good = goodUp ? d >= 0 : d <= 0;
    return `<span class="delta ${good ? 'up' : 'down'}">${d >= 0 ? '▲' : '▼'} ${pct(Math.abs(d), false)}</span>`;
  };

  /* ---------------- render ---------------- */
  let lastKey = '';
  function render() {
    if (!S) return;
    const key = vkey();
    const main = $('#main');
    const keepScroll = key === lastKey ? scrollY : 0;
    lastKey = key;
    if (document.activeElement?.id !== 'gsearch') paintFilterBar();
    paintHeader();
    hideTipNow();
    ({ painel: renderPainel, piloto: renderPiloto, vender: renderVender, comprar: renderComprar, avaliar: renderAvaliar, mercado: renderMercado, config: renderConfig })[route.view]();
    document.title = (route.view === 'mercado' ? SUBS[route.sub] : VIEWS[route.view]) + ' · RCI Market';
    if (keepScroll) requestAnimationFrame(() => scrollTo(0, keepScroll)); else scrollTo(0, 0);
    main.classList.remove('loading');
  }
  const hideTipNow = () => Charts.hideTip();
  const viewHead = (title, sub, act = '') => `<div class="view-h"><div><h2>${title}</h2>${sub ? `<p>${sub}</p>` : ''}</div>${act ? `<span class="grow"></span>${act}` : ''}</div>`;
  const isView = (k) => vkey() === k;

  /* ================= PAINEL ================= */
  function renderPainel() {
    const v = $('#main');
    if (!S.scans.length && !S.listings.length) {
      v.innerHTML = `<div class="state"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z"/></svg><h2>Bem-vindo</h2><p>Ainda não há dados. Em <a href="#/config">Config</a>, instale o botão <b>RCI Sync</b> na barra de favoritos e clique nele com o jogo aberto.</p></div>`;
      return;
    }
    const all = salesRows();
    const fit = (s) => itemOk(s.itemId, s.cat) && acctOk(s);
    const sales = all.filter((s) => fit(s) && inPeriod(s.at));
    const prev = !F.d && periodDays() !== Infinity ? all.filter((s) => fit(s) && s.at < Date.now() - periodDays() * DAY && s.at >= Date.now() - 2 * periodDays() * DAY) : null;
    const nudges = new Set((S.queue || []).filter((q) => q.action === 'cleanup').map((q) => q.id));
    const active = S.listings.filter((l) => l.status === 'ATIVA' && !nudges.has(l.id)).map(analyzeListing);
    const activeF = active.filter((a) => itemOk(a.L.itemId, a.L.categoria) && acctOk(a.L));
    const under = activeF.filter((a) => a.state === 'undercut');
    const tts = median(sales.map((s) => s.tts).filter((x) => x != null));
    const lab = (S.trades || []).filter((t) => t.status === 'vendido' && inPeriod(t.soldAt || t.openedAt) && itemOk(t.itemId) && acctOk(t));
    const days = dayList(all.at(-1)?.at);
    const daily = new Map(days.map((d) => [d, { net: 0, n: 0 }]));
    for (const s of all) if (fit(s)) { const d = daily.get(dayKey(s.at)); if (d) { d.net += s.net || 0; d.n++; } }
    const net = sum(sales, (s) => s.net);
    v.innerHTML = `
      ${viewHead('Painel', `Suas vendas e anúncios · ${periodText()}${filtNote()}`, acctSeg())}
      <div class="kpis">
        <div class="tile hero"><div class="k">Líquido recebido · ${esc(periodText())}</div><div class="v">${z(net)}</div><div class="s">${delta(net, prev ? sum(prev, (s) => s.net) : null)} ${prev && sum(prev, (s) => s.net) > 0 ? `vs ${z(sum(prev, (s) => s.net))} nos ${F.p} dias anteriores` : `${sales.length} vendas`}</div>${spark([...daily.values()].map((d) => d.net))}</div>
        ${tile('Vendas', z(sales.length), `bruto ${zs(sum(sales, (s) => s.gross))} · taxa ${zs(sum(sales, (s) => s.fee))}`)}
        ${tile('Tempo mediano p/ vender', dur(tts), `${sales.filter((s) => s.tts != null).length} vendas com data de anúncio`)}
        ${tile('Anúncios ativos', z(activeF.length), `valor ${zs(sum(activeF, (a) => a.L.precoMinor))} zeny`)}
        <a class="tile" href="${hashFor({ view: 'vender', f: { ...F, st: 'undercut' }, i: null })}" style="color:inherit;text-decoration:none"><div class="k">Superados por alguém</div><div class="v ${under.length ? 'down' : ''}">${under.length}</div><div class="s">de ${activeF.length} ativos · ver em Vender →</div></a>
        ${tile('Laboratório: lucro', `<span class="${sum(lab, (t) => t.profit) >= 0 ? '' : 'down'}">${z(sum(lab, (t) => t.profit))}</span>`, `${lab.length} revenda(s) no período`)}
        ${capitalTiles()}
      </div>
      <div class="grid g3">
        ${card('Líquido por dia', `${F.cat || F.item ? 'Só o filtro atual · ' : ''}clique num dia para filtrar`, '<div id="ch-daily"></div>')}
        ${card('Por categoria', 'Líquido no período · clique para filtrar', '<div id="ch-cat"></div>')}
      </div>
      <div class="grid g3r">
        ${card('Itens que mais renderam', 'Líquido no período · clique para filtrar', '<div id="ch-items"></div>')}
        ${card('Precisa de atenção', 'Anúncios superados ou parados acima da média · clique para ver o item', attentionTable(under, activeF), { act: `<a class="btn ghost sm" href="${hashFor({ view: 'vender', i: null })}">Abrir Vender →</a>` })}
      </div>
      ${card(`Vendas <span class="muted small">(${sales.length})</span>`, 'O que você vendeu, com o preço, a média de 7 dias de hoje e quanto tempo ficou anunciado', salesTable(sales), { act: '<button class="btn ghost sm" id="csv-sales">Exportar CSV</button>', cls: 'flush' })}
      ${buysAndMail()}`;
    Charts.columns($('#ch-daily'), days.map((d) => { const x = daily.get(d); return { key: d, label: dayLabel(d), v: x.net, tip: Charts.head(esc(dayLong(d))) + Charts.row(null, z(x.net) + ' zeny', 'líquido') + `<div class="tt-s">${x.n} venda(s)</div>` }; }),
      { onClick: (d) => setF('d', d.key), selKey: F.d, empty: 'Nenhuma venda no período.' });
    const byCat = new Map();
    for (const s of all) if (inPeriod(s.at) && (!F.item || String(s.itemId) === String(F.item))) { const k = s.cat || 'outros'; const g = byCat.get(k) || { net: 0, n: 0 }; g.net += s.net || 0; g.n++; byCat.set(k, g); }
    Charts.hbars($('#ch-cat'), [...byCat].sort((a, b) => b[1].net - a[1].net).map(([k, g]) => ({ key: k, label: catName(k), values: [g.net], tip: Charts.head(esc(catName(k))) + Charts.row(null, z(g.net) + ' zeny') + `<div class="tt-s">${g.n} venda(s)</div>` })),
      { onClick: (r) => setF('cat', r.key), selKey: F.cat, labelW: 110, empty: 'Nenhuma venda no período.' });
    const byItem = new Map();
    for (const s of all) if (inPeriod(s.at) && (!F.cat || s.cat === F.cat)) { const k = String(s.itemId ?? s.nome); const g = byItem.get(k) || { nome: s.nome, id: s.itemId, net: 0, n: 0 }; g.net += s.net || 0; g.n++; byItem.set(k, g); }
    Charts.hbars($('#ch-items'), [...byItem.values()].sort((a, b) => b.net - a.net).slice(0, 10).map((g) => ({ key: String(g.id), label: g.nome, values: [g.net], tip: Charts.head(esc(g.nome)) + Charts.row(null, z(g.net) + ' zeny') + `<div class="tt-s">${g.n} venda(s)</div>` })),
      { onClick: (r) => setF('item', r.key), selKey: F.item, empty: 'Nenhuma venda no período.' });
    bindAcct(v);
    $('#csv-sales').onclick = () => downloadCsv('vendas.csv', ['data', 'conta', 'item', 'qtd', 'bruto', 'taxa', 'liquido', 'preco_un', 'tempo_para_vender_h'],
      sales.map((s) => [new Date(s.at).toISOString(), acctOf(s) === 'alt' ? 'conta 2' : 'principal', s.nome, s.qty, s.gross ?? '', s.fee ?? '', s.net, s.unit ? Math.round(s.unit) : '', s.tts != null ? (s.tts / 36e5).toFixed(1) : '']));
  }
  function attentionTable(under, active) {
    const stale = active.filter((a) => a.state !== 'undercut' && a.age > 3 * DAY && a.vsAvg != null && a.vsAvg > 0.25);
    const rows = [...under.sort((a, b) => (b.gap || 0) - (a.gap || 0)), ...stale].slice(0, 8);
    if (!rows.length) return '<div class="empty">✓ Tudo certo: nenhum anúncio superado.</div>';
    return `<div class="tw"><table><thead><tr><th>Item</th><th class="num">Seu preço</th><th class="num">Menor outro</th><th class="num">Sugestão</th><th></th></tr></thead><tbody>
      ${rows.map((a) => `<tr class="click" data-item="${a.L.itemId}"><td>${itemCell(a.L.nome, a.L.icone, a.L)}</td><td class="num">${z(a.myUnit)}</td><td class="num">${z(a.lowestSimilar ?? a.lowestOther)}</td><td class="num">${(() => { const sg = suggest(a); return sg ? z(sg.price) : '–'; })()}</td><td>${a.state === 'undercut' ? stateChip(a) : '<span class="chip warn">⏸ parado, acima da média</span>'}</td></tr>`).join('')}
    </tbody></table></div>`;
  }
  function salesTable(sales) {
    if (!sales.length) return '<div class="empty">Nenhuma venda para este filtro.</div>';
    return `<div class="tw tall"><table><thead><tr><th>Vendido em</th><th>Item</th><th class="num">Preço</th><th class="num">Líquido</th><th class="num">Preço un.</th><th class="num">Média 7d hoje</th><th class="num">vs média</th><th class="num">Tempo p/ vender</th></tr></thead><tbody>
      ${sales.slice(0, 200).map((s) => `<tr class="click" data-item="${s.itemId ?? ''}"><td class="nowrap">${dt(s.at)}</td><td>${itemCell(s.nome, s.icone, s.l || { acct: s.acct })}</td><td class="num">${z(s.gross)}</td><td class="num"><b>${z(s.net)}</b></td>
        <td class="num">${z(s.unit)}</td><td class="num">${z(s.avg7)}</td><td class="num ${s.unit && s.avg7 ? (s.unit >= s.avg7 ? 'up' : 'down') : ''}">${s.unit && s.avg7 ? pct((s.unit - s.avg7) / s.avg7) : '–'}</td><td class="num">${dur(s.tts)}</td></tr>`).join('')}
    </tbody></table></div>`;
  }
  function buysAndMail() {
    const buys = S.events.filter((e) => e.tipo === 'COMPRA' && inPeriod(e.em) && acctOk(e)).sort((a, b) => b.em - a.em);
    const mails = S.mails.filter((m) => m.parsed && m.parsed.kind !== 'other' && inPeriod(m.firstSeen)).sort((a, b) => b.firstSeen - a.firstSeen);
    return `<details class="card" style="margin-top:16px"><summary>Suas compras no período <span class="muted small">(${buys.length})</span></summary>${buys.length ? `<div class="tw mid"><table><thead><tr><th>Quando</th><th>Resumo</th><th class="num">Valor</th></tr></thead><tbody>
        ${buys.slice(0, 80).map((e) => `<tr><td class="nowrap">${dt(e.em)}</td><td>${esc(e.resumo)} ${acctTag(e)}</td><td class="num">${z(e.valorMinor)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">Nenhuma compra registrada no período.</div>'}</details>
      ${mails.length ? `<details class="card"><summary>Correio (lido pelo sync) <span class="muted small">(${mails.length})</span></summary><div class="tw mid"><table><thead><tr><th>Visto em</th><th>Tipo</th><th>Item</th><th class="num">Bruto</th><th class="num">Líquido</th></tr></thead><tbody>
        ${mails.slice(0, 80).map((m) => `<tr><td>${dt(m.firstSeen)}</td><td>${esc(m.titulo)}</td><td>${esc(m.parsed.item || '')}${m.parsed.qty > 1 ? ' x' + m.parsed.qty : ''}</td><td class="num">${z(m.parsed.gross)}</td><td class="num">${z(m.parsed.net)}</td></tr>`).join('')}</tbody></table></div></details>` : ''}`;
  }

  /* ================= VENDER ================= */
  function renderVender() {
    const v = $('#main');
    const nudges = new Set((S.queue || []).filter((q) => q.action === 'cleanup').map((q) => q.id));
    const activeAll = S.listings.filter((l) => l.status === 'ATIVA' && !nudges.has(l.id) && acctOk(l)).map(analyzeListing);
    const H = patience();
    // commands go through the game tab that opened this panel: only that account's listings can be selected
    const linked = R.linkRole ? R.linkRole() : null;
    const mineHere = (L) => !hasAlt() || acctOf(L) === (linked || 'main');
    const order = { undercut: 0, nodata: 1, best: 2, alone: 3 };
    const rowsAll = activeAll.map((a) => ({ a, s: suggest(a), q: (S.queue || []).find((q) => q.id === a.L.id) }))
      .sort((x, y) => order[x.a.state] - order[y.a.state] || ((y.s ? y.s.at.ev - y.s.now.ev : 0) - (x.s ? x.s.at.ev - x.s.now.ev : 0)));
    const rows = rowsAll.filter((x) => itemOk(x.a.L.itemId, x.a.L.categoria) && (!F.st || x.a.state === F.st));
    const active = rows.map((x) => x.a);
    const locked = (L) => L.travadaAte && L.travadaAte > Date.now();
    const sel = ui.sell;
    for (const id of [...sel]) if (!activeAll.some((a) => a.L.id === id)) sel.delete(id);
    const under = active.filter((a) => a.state === 'undercut').length;
    const evNow = rows.reduce((t, x) => t + (x.s ? x.s.now.ev : 0), 0), evSug = rows.reduce((t, x) => t + (x.s ? x.s.at.ev : 0), 0);
    const link = R.gameLink();
    const fairCell = (x) => {
      if (!x.s) return '–';
      const f = x.s.inp.fm;
      const why = !f ? '<div class="small muted">média 7d</div>' : f.bySubstitute ? `<div class="small muted" title="um comprador pode levar ${esc(f.bySubstitute.nome)} com runas iguais ou melhores">limite: ${esc(f.bySubstitute.nome)}</div>`
        : f.bySales ? '<div class="small muted" title="limitado pelas vendas reais do item">limite: vendas reais</div>'
        : f.byComps ? `<div class="small muted" title="mesmo item, mesmas runas (iguais ou melhores): ${f.evidence.sales} venda(s), ${f.evidence.asks} anúncio(s). O modelo dizia ${zs(f.modelValue)}">${f.evidence.sales} venda(s) iguais</div>`
        : f.modelOnly ? `<div class="small muted" title="nenhuma venda ou anúncio do mesmo item com essas runas: valor só do modelo, que costuma subestimar runas altas">só modelo · sem vendas iguais</div>`
        : `<div class="small muted" title="${f.evidence ? f.evidence.sales + ' venda(s), ' + f.evidence.asks + ' anúncio(s) iguais' : ''}">confiança ${f.confidence}</div>`;
      return `${z(x.s.inp.F)}${why}`;
    };
    const actionCell = (x) => {
      if (!x.q) return locked(x.a.L) ? `<span class="small muted" title="regra do jogo: 1h depois de anunciar">🔒 até ${new Date(x.a.L.travadaAte).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</span>` : '';
      const last = (x.q.log || []).at(-1);
      return `<span class="chip ${x.q.status === 'erro' ? 'bad' : /relistado|retirado|vendido|anunciado|limpo/.test(x.q.status) ? 'good' : 'warn'}" title="${esc(last ? (last.error || last.lines.join(' · ')) : '')}">${esc(x.q.status)}</span>`;
    };
    const selectable = active.filter((a) => !locked(a.L) && mineHere(a.L));
    // what each listed piece cost: the autopilot/lab position behind the listing; your own pieces cost nothing
    const paidBy = new Map((S.trades || []).filter((t) => t.newListingId).map((t) => [t.newListingId, t]));
    const paidCell = (L) => {
      const t = paidBy.get(L.id);
      if (!t) return '<span class="muted small" title="item seu (não comprado pelo piloto/laboratório)">seu</span>';
      const q = L.quantidade || 1, net = (L.precoMinor || 0) * FEE - (t.buyPrice || 0);
      return `${z((t.buyPrice || 0) / q)}<div class="small ${net >= 0 ? 'up' : 'down'}" title="se vender pelo seu preço, depois da taxa de 5%">${net >= 0 ? '+' : ''}${zs(net)} no seu preço</div>`;
    };
    v.innerHTML = `
      ${viewHead('Vender', 'Seus anúncios ativos, o preço justo de cada um e quanto mudar para vender no prazo' + filtNote(), `
        <div class="toolbar" style="margin:0">
          ${acctSeg()}
          <span class="muted small">Vender em até</span>
          <div class="seg">${[3, 7, 14, 30].map((d) => `<button data-pat="${d}" class="${d === H ? 'on' : ''}">${d} dias</button>`).join('')}</div>
          <span class="muted small">com chance de</span>
          <div class="seg">${[0.5, 0.7, 0.9].map((q) => `<button data-target="${q}" class="${q === targetP() ? 'on' : ''}">${q * 100}%</button>`).join('')}</div>
          <button class="btn ghost sm" data-sim="">Simulador</button>
        </div>`)}
      <div class="kpis">
        ${tile('Anúncios ativos', z(active.length), hasAlt() ? `principal ${active.filter((a) => acctOf(a.L) === 'main').length} (${zs(sum(active.filter((a) => acctOf(a.L) === 'main'), (a) => a.L.precoMinor))}) · conta 2 ${active.filter((a) => acctOf(a.L) === 'alt').length} (${zs(sum(active.filter((a) => acctOf(a.L) === 'alt'), (a) => a.L.precoMinor))})` : `${zs(sum(active, (a) => a.L.precoMinor))} zeny anunciados`)}
        ${tile('Com similar mais barato', `<span class="${under ? 'down' : ''}">${under}</span>`, under ? 'baixe ou iguale o rival' : '✓ nenhum superado')}
        ${tile(`Valor esperado em ${H}d`, zs(evSug), `agora ${zs(evNow)} → ${evSug >= evNow ? '+' : ''}${zs(evSug - evNow)} com os sugeridos`)}
        ${tile('Modelo', '×' + (S.sim?.level?.factor || 1).toFixed(2), esc(`k = ${(S.sim?.k || 2.5).toFixed(1)} · ${S.sim?.level?.sold || 0} vendas com runas`))}
      </div>
      <div class="grid g2">
        ${card('Anúncios por situação', 'Comparado com os iguais ou melhores à venda · clique para filtrar', '<div id="ch-st"></div>')}
        ${card('Valor anunciado por categoria', 'Soma dos preços · clique para filtrar', '<div id="ch-vcat"></div>')}
      </div>
      <div class="batchbar">
        <label class="chk"><input type="checkbox" id="sel-all" ${sel.size && sel.size === selectable.length ? 'checked' : ''}> todos${F.st || F.item || F.cat ? ' (do filtro)' : ''}</label>
        <span><b>${sel.size}</b> selecionado(s)</span>
        <button class="btn primary sm" id="b-reprice" ${sel.size && link ? '' : 'disabled'}>Reprecificar para o “Novo preço”</button>
        <button class="btn sm" id="b-pull" ${sel.size && link ? '' : 'disabled'}>Retirar do mercado</button>
        <span class="grow"></span>
        ${link ? '<button class="btn ghost sm" id="q-refresh" title="lê seus anúncios agora pela aba do jogo">atualizar meus anúncios</button> <span class="chip good">● ligado ao jogo</span>' : '<span class="chip warn" title="Abra este painel pelo botão RCI Sync na aba do jogo">⚠ sem ligação com o jogo</span>'}
      </div>
      <div class="card flush"><div class="tw">${rows.length ? `<table><thead><tr><th></th><th>Item</th><th class="num" title="quanto foi pago pela peça (compras do piloto e do laboratório)">Pago</th><th class="num">Seu preço</th><th class="num" title="preço competitivo estimado para este item com estas runas">Valor justo</th>
        <th>Concorrência</th><th class="num">Novo preço</th><th class="num">Chance em ${H}d</th><th>Ação</th><th></th></tr></thead><tbody>
        ${rows.map((x) => `<tr class="${sel.has(x.a.L.id) ? 'sel' : ''}">
          <td><input type="checkbox" class="chk" aria-label="selecionar" data-sel="${esc(x.a.L.id)}" ${sel.has(x.a.L.id) ? 'checked' : ''} ${locked(x.a.L) ? 'disabled title="travado (1h após anunciar)"' : !mineHere(x.a.L) ? `disabled title="anúncio da ${esc(acctName(acctOf(x.a.L)))}: o piloto dela cuida; comandos à mão só pelo painel aberto na aba do jogo dessa conta"` : ''}></td>
          <td>${itemCell(x.a.L.nome, x.a.L.icone, x.a.L, x.a.L.itemId)}</td>
          <td class="num">${paidCell(x.a.L)}</td>
          <td class="num">${z(x.a.myUnit)}<div class="small muted">há ${dur(x.a.age)}</div></td>
          <td class="num">${fairCell(x)}</td>
          <td>${stateChip(x.a)}${x.s && x.s.inp.S != null ? `<div class="small muted">mais barato: ${z(x.s.inp.S)}</div>` : ''}</td>
          <td class="num"><input class="price-in" type="number" min="1" step="1" aria-label="novo preço" data-newprice="${esc(x.a.L.id)}" value="${x.q && x.q.toPrice ? x.q.toPrice : x.s ? x.s.price : Math.round(x.a.myUnit)}">
            ${x.s ? `<div class="small ${x.s.price < x.a.myUnit ? 'down' : 'up'}">${pct((x.s.price - x.a.myUnit) / x.a.myUnit)}${x.s.floored ? ' · lento' : ''}</div>` : ''}</td>
          <td class="num">${x.s ? `${pct(x.s.now.P, false)} → <b>${pct(x.s.at.P, false)}</b>` : '–'}</td>
          <td>${actionCell(x)}</td>
          <td><button class="btn ghost sm" data-sim="${esc(x.a.L.id)}" title="ver a curva preço × chance">curva</button></td></tr>`).join('')}
      </tbody></table>` : `<div class="empty">${activeAll.length ? 'Nenhum anúncio para este filtro.' : 'Sem anúncios ativos.'}</div>`}</div></div>
      <details class="card" ${(S.queue || []).some((q) => /executando|aguardando|limpeza agendada/.test(q.status)) ? 'open' : ''}><summary>Histórico de ações e limpezas <span class="muted small">(${(S.queue || []).length})</span></summary>${queueCard()}</details>`;
    // charts
    const stc = new Map(); for (const a of activeAll.filter((a) => itemOk(a.L.itemId, a.L.categoria))) stc.set(a.state, (stc.get(a.state) || 0) + 1);
    Charts.hbars($('#ch-st'), ['undercut', 'nodata', 'best', 'alone'].filter((k) => stc.get(k)).map((k) => ({ key: k, label: cap(ST_NAME[k]), values: [stc.get(k)], tip: Charts.head(esc(cap(ST_NAME[k]))) + Charts.row(null, stc.get(k) + ' anúncio(s)') })),
      { onClick: (r) => setF('st', r.key), selKey: F.st, fmt: (x) => String(Math.round(x)), labelW: 110, empty: 'Sem anúncios.' });
    const vc = new Map(); for (const a of activeAll.filter((a) => (!F.item || String(a.L.itemId) === F.item) && (!F.st || a.state === F.st))) { const k = a.L.categoria || 'outros'; const g = vc.get(k) || { v: 0, n: 0 }; g.v += a.L.precoMinor; g.n++; vc.set(k, g); }
    Charts.hbars($('#ch-vcat'), [...vc].sort((a, b) => b[1].v - a[1].v).map(([k, g]) => ({ key: k, label: catName(k), values: [g.v], tip: Charts.head(esc(catName(k))) + Charts.row(null, z(g.v) + ' zeny') + `<div class="tt-s">${g.n} anúncio(s)</div>` })),
      { onClick: (r) => setF('cat', r.key), selKey: F.cat, labelW: 110, empty: 'Sem anúncios.' });
    // selection + batch
    v.querySelectorAll('[data-sel]').forEach((cb) => (cb.onchange = () => { cb.checked ? sel.add(cb.dataset.sel) : sel.delete(cb.dataset.sel); rerender('vender'); }));
    $('#sel-all').onchange = (e) => { sel.clear(); if (e.target.checked) selectable.forEach((a) => sel.add(a.L.id)); rerender('vender'); };
    v.querySelectorAll('[data-newprice]').forEach((i) => (i.onchange = () => { const q = (S.queue || []).find((x) => x.id === i.dataset.newprice); if (q) saveQueue('update', { id: q.id, toPrice: Math.max(1, Math.round(+i.value || 0)) }).catch(() => {}); }));
    const priceOf = (id) => Math.max(1, Math.round(+(v.querySelector(`[data-newprice="${CSS.escape(id)}"]`)?.value || 0)));
    $('#b-reprice').onclick = () => runBatch([...sel], 'reprice', priceOf);
    $('#b-pull').onclick = () => runBatch([...sel], 'pull', priceOf);
    bindAcct(v);
    v.querySelectorAll('[data-pat]').forEach((b) => (b.onclick = () => { localStorage.rciPatience = b.dataset.pat; ui.sim.H = null; rerender('vender'); }));
    v.querySelectorAll('[data-target]').forEach((b) => (b.onclick = () => { localStorage.rciTarget = b.dataset.target; rerender('vender'); }));
    bindQueue(v);
  }
  // re-render only if that view is on screen
  function rerender(view) { if (S && (!view || route.view === view)) render(); else paintHeader(); }

  /* ---------- repricing queue + game commands (behaviour unchanged) ---------- */
  const sendCmd = (cmd, args) => R.sendCmd(cmd, args);
  let batchRunning = false;
  async function runBatch(ids, action, priceOf) {
    if (batchRunning || !ids.length) return;
    const L = ids.map((id) => S.listings.find((l) => l.id === id)).filter(Boolean);
    const lines = L.map((l) => `• ${l.nome}${l.refino ? ' +' + l.refino : ''}${optText(l.opcoes) ? ' (' + optText(l.opcoes) + ')' : ''}: ${z(l.precoMinor / (l.quantidade || 1))}${action === 'pull' ? ' → retirar' : ' → ' + z(priceOf(l.id))}`);
    if (!confirm(`${action === 'pull' ? 'RETIRAR do mercado' : 'REPRECIFICAR'} ${L.length} anúncio(s):\n\n${lines.join('\n')}\n\n${action === 'pull' ? 'Os itens voltam pelo Correio e são coletados.' : 'Cada um é cancelado, coletado do Correio e anunciado de novo. A taxa de 5% só é cobrada na venda.'}\n\nConfirmar?`)) return;
    batchRunning = true;
    try {
      for (const l of L) {
        await saveQueue('add', { id: l.id, nome: l.nome, itemId: l.itemId, refino: l.refino || 0, opcoes: l.opcoes || [], cartas: l.cartas || [], quantidade: l.quantidade || 1, icone: l.icone,
          fromPrice: l.precoMinor / (l.quantidade || 1), toPrice: priceOf(l.id), action, status: 'na fila', log: [] }).catch(() => {});
      }
      rerender('vender');
      for (const l of L) {
        const q = (S.queue || []).find((x) => x.id === l.id);
        if (q) await runQueueItem(q, false, { noConfirm: true, noRefresh: true });
        ui.sell.delete(l.id);
      }
      await refreshMine();
    } finally { batchRunning = false; rerender('vender'); }
  }
  async function saveQueue(op, item) {
    const r = await fetch('/api/queue', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ op, item }) }).then((x) => x.json());
    if (r.ok === false) { await load(); throw new Error(r.error || 'fila desatualizada'); }
    S.queue = r.queue;
  }
  async function refreshMine() {
    const r = await sendCmd('mine', {});
    if (r.ok && r.mine) { await api('/api/ingest', { kind: 'mine', ...r.mine }); await load(); return true; }
    return false;
  }
  const stepText = (s) => `${s.step}: ${s.ok ? 'feito' : s.skipped ? s.skipped : s.would ? 'enviaria ' + (typeof s.would === 'string' ? s.would : `${s.would.method} ${s.would.path} ${JSON.stringify(s.would.body)}`) : s.note || (s.collected ? 'coletado' : s.found === false ? 'não encontrado' : '')}`;
  const waiting = new Map();
  async function trackNudge(n) {
    if (!n || !n.id) return;
    await saveQueue('add', { id: n.id, nome: n.nome, itemId: n.itemId, refino: 0, opcoes: [], cartas: [], quantidade: 1, fromPrice: n.price, toPrice: n.price,
      action: 'cleanup', status: 'limpeza agendada', unlockAt: n.unlockAt, note: 'anúncio só para atualizar o inventário; cancelo e coleto às ' + new Date(n.unlockAt + 60000).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }), log: [] }).catch(() => {});
  }
  function scheduleCleanup(q) {
    clearTimeout(waiting.get(q.id));
    const wait = Math.max(5000, (q.unlockAt || 0) + 60000 - Date.now());
    waiting.set(q.id, setTimeout(async () => {
      const cur = (S.queue || []).find((x) => x.id === q.id);
      if (!cur || cur.status !== 'limpeza agendada') return;
      if (R.pendingCount()) { scheduleCleanup({ ...cur, unlockAt: Date.now() - 30000 }); return; }   // busy: try again in a moment
      const r = await sendCmd('pull', { listingId: q.id, nome: q.nome, itemId: q.itemId, collect: true });
      const tries = (cur.tries || 0) + 1;
      const done = r.ok || r.sold;
      try { await saveQueue('update', { id: q.id, tries, status: r.sold ? 'vendido' : done ? 'limpo' : tries >= 6 ? 'erro' : 'limpeza agendada', unlockAt: done ? cur.unlockAt : Date.now() + 240000 - 60000,
        note: done ? 'cancelado e coletado' : r.error, log: [...(cur.log || []), { at: Date.now(), ok: !!r.ok, lines: (r.steps || []).map(stepText), error: r.error || null }].slice(-6) }); } catch (e) {}
      if (!done && tries < 6) scheduleCleanup({ ...cur, unlockAt: Date.now() + 240000 - 60000 });
      await refreshMine(); rerender('vender');
    }, wait));
  }
  function scheduleListRetry(q, attempt = 1) {
    clearTimeout(waiting.get(q.id));
    if (attempt > 10) { saveQueue('update', { id: q.id, status: 'erro', note: 'O item não apareceu no inventário do mercado em 15 min. Confira na Mochila e use "anunciar do inventário".' }).then(() => rerender('vender')).catch(() => {}); return; }
    waiting.set(q.id, setTimeout(async () => {
      const cur = (S.queue || []).find((x) => x.id === q.id);
      if (!cur || cur.status !== 'aguardando item') return;
      const r = await sendCmd('list', { listingId: q.id, nome: q.nome, itemId: q.itemId, refino: q.refino, opcoes: q.opcoes, cartas: q.cartas, precoMinor: q.toPrice, allowNudge: !cur.nudged });
      if (r.nudge) { await trackNudge(r.nudge); try { await saveQueue('update', { id: q.id, nudged: true }); } catch (e) {} }
      if (r.ok) {
        const log = [...(cur.log || []), { at: Date.now(), ok: true, lines: (r.steps || []).map(stepText), error: null }].slice(-6);
        try { await saveQueue('update', { id: q.id, status: 'relistado', log, note: '' }); } catch (e) {}
        await refreshMine(); rerender('vender');
      } else scheduleListRetry(q, attempt + 1);
    }, 90000));
  }
  async function runQueueItem(q, dryRun, opts = {}) {
    if (!q || !q.itemId) { alert('Esta linha está sem os dados do item. Tire da fila e adicione de novo.'); return; }
    if (!dryRun && !opts.noConfirm) {
      const what = q.action === 'list' ? `ANUNCIAR do inventário: ${q.nome}${q.refino ? ' +' + q.refino : ''} (${optText(q.opcoes) || 'sem runas'}) por ${z(q.toPrice)} a unidade.`
        : q.action === 'pull' ? `RETIRAR do mercado: ${q.nome}${q.refino ? ' +' + q.refino : ''} (${optText(q.opcoes) || 'sem runas'}), anunciado a ${z(q.fromPrice)}.\n\nO anúncio será cancelado e o item volta pelo Correio.`
        : `REPRECIFICAR: ${q.nome}${q.refino ? ' +' + q.refino : ''} (${optText(q.opcoes) || 'sem runas'})\nde ${z(q.fromPrice)} para ${z(q.toPrice)} por unidade.\n\nO anúncio atual será cancelado, o item coletado do Correio e anunciado de novo. A taxa de 5% só é cobrada na venda.`;
      if (!confirm(what + '\n\nConfirmar?')) return;
    }
    try { await saveQueue('update', { id: q.id, status: dryRun ? q.status : 'executando' }); } catch (e) { alert(e.message); rerender('vender'); return; }
    rerender('vender');
    const r = await sendCmd(q.action === 'pull' ? 'pull' : q.action === 'list' ? 'list' : 'reprice', { listingId: q.id, nome: q.nome, itemId: q.itemId, refino: q.refino, opcoes: q.opcoes, cartas: q.cartas, precoMinor: q.toPrice, dryRun, allowNudge: !q.nudged });
    if (r.nudge) { await trackNudge(r.nudge); try { await saveQueue('update', { id: q.id, nudged: true }); } catch (e) {} }
    const lines = (r.steps || []).map(stepText);
    const cancelled = (r.steps || []).some((x) => x.step === 'cancelar' && (x.ok || x.skipped));
    const waitForItem = !dryRun && !r.ok && !r.sold && q.action !== 'pull' && cancelled && /inventário/.test(r.error || '');
    if (r.ok && !dryRun && q.action !== 'pull') {
      const ls = (r.steps || []).find((x) => x.step === 'anunciar' && x.ok);
      const tr = (S.trades || []).find((t) => t.newListingId === q.id && OPEN_T(t));
      if (ls && ls.listingId && tr) await tradeUpdate(tr.id, { newListingId: ls.listingId, targetPrice: q.toPrice }).catch(() => {});
    }
    const status = r.sold ? 'vendido' : dryRun ? q.status : r.ok ? (q.action === 'pull' ? 'retirado' : q.action === 'list' ? 'anunciado' : 'relistado') : waitForItem ? 'aguardando item' : 'erro';
    const log = [...(q.log || []), { at: Date.now(), dryRun, ok: r.ok, lines, error: r.error || null }].slice(-6);
    try { await saveQueue('update', { id: q.id, status, log, note: r.ok ? (dryRun ? 'simulação ok' : '') : waitForItem ? 'Anúncio cancelado. Esperando o item aparecer no inventário do mercado (o jogo demora a salvar); tento anunciar a cada 90 s.' : r.error }); } catch (e) {}
    if (waitForItem) scheduleListRetry(q);
    if (!dryRun && !opts.noRefresh) await refreshMine();
    rerender('vender');
  }
  function queueCard() {
    const Q = S.queue || [];
    if (!Q.length) return '<div class="empty">Nenhuma ação na fila.</div>';
    const link = R.gameLink();
    return `<p class="muted small" style="margin-top:0">Cada linha só roda quando você clica em Executar (e confirma). Reprecificar = cancelar o anúncio, coletar o item do Correio e anunciar de novo. Anúncios ficam travados 1h depois de criados (regra do jogo). "Simular" só lê e mostra o que seria enviado.</p>
      <div class="tw mid"><table><thead><tr><th>Item</th><th class="num">Atual</th><th>Ação</th><th class="num">Novo preço un.</th><th>Situação</th><th></th></tr></thead><tbody>
      ${Q.map((q) => { const last = (q.log || []).at(-1); return `<tr>
        <td>${itemCell(q.nome, q.icone, q, q.itemId)}</td><td class="num">${z(q.fromPrice)}</td>
        <td>${q.action === 'cleanup' ? '<span class="small muted" title="anúncio de 1 item barato só para forçar o mercado a reler o inventário">limpeza (atualização do inventário)</span>' : `<select data-qaction="${esc(q.id)}" aria-label="ação"><option value="reprice" ${q.action !== 'pull' && q.action !== 'list' ? 'selected' : ''}>reprecificar</option><option value="pull" ${q.action === 'pull' ? 'selected' : ''}>retirar</option><option value="list" ${q.action === 'list' ? 'selected' : ''}>anunciar do inventário</option></select>`}</td>
        <td class="num">${q.action === 'pull' || q.action === 'cleanup' ? '–' : `<input type="number" class="price-in" min="1" step="1" value="${q.toPrice}" data-qprice="${esc(q.id)}" aria-label="novo preço">`}</td>
        <td><span class="chip ${q.status === 'erro' ? 'bad' : /relistado|retirado|vendido|anunciado|limpo/.test(q.status) ? 'good' : /aguardando item|limpeza agendada/.test(q.status) ? 'warn' : ''}">${esc(q.status)}</span>${q.note && (q.status === 'aguardando item' || q.status === 'limpeza agendada') ? `<div class="small muted">${esc(q.note)}</div>` : ''}
          ${last ? `<div class="small muted" style="max-width:420px;white-space:normal">${last.dryRun ? 'simulação: ' : ''}${esc(last.error || '')}${last.lines.map((l) => '<br>· ' + esc(l)).join('')}</div>` : ''}</td>
        <td class="nowrap">${q.action === 'cleanup' ? '' : `<button class="btn ghost sm" data-qsim="${esc(q.id)}" ${link ? '' : 'disabled'}>simular</button>`}
          ${q.action === 'cleanup' ? '' : `<button class="btn primary sm" data-qrun="${esc(q.id)}" ${link && !R.pendingCount() ? '' : 'disabled'}>${q.status === 'erro' || q.status === 'executando' ? 'executar de novo' : 'executar'}</button>`}
          <button class="btn ghost sm" data-qdel="${esc(q.id)}" title="tirar da fila" aria-label="tirar da fila">✕</button></td></tr>`; }).join('')}
      </tbody></table></div>`;
  }
  // resume waiting rows after a reload of this page (the old dashboard did this on every load)
  function resumeQueue() {
    if (!R.gameLink()) return;
    for (const q of S.queue || []) {
      if (q.status === 'aguardando item' && !waiting.has(q.id)) scheduleListRetry(q);
      if (q.action === 'cleanup' && q.status === 'limpeza agendada' && !waiting.has(q.id)) scheduleCleanup(q);
    }
  }
  function bindQueue(root) {
    const byQ = (id) => (S.queue || []).find((q) => q.id === id);
    const rf = root.querySelector('#q-refresh'); if (rf) rf.onclick = async () => { rf.disabled = true; rf.textContent = 'lendo…'; const ok = await refreshMine(); if (!ok) alert('Não consegui ler seus anúncios pela aba do jogo.'); rerender('vender'); };
    root.querySelectorAll('[data-qdel]').forEach((b) => (b.onclick = async () => { await saveQueue('remove', { id: b.dataset.qdel }); rerender('vender'); }));
    root.querySelectorAll('[data-qaction]').forEach((s) => (s.onchange = async () => { try { await saveQueue('update', { id: s.dataset.qaction, action: s.value }); } catch (e) { alert(e.message); } rerender('vender'); }));
    root.querySelectorAll('[data-qprice]').forEach((i) => (i.onchange = async () => { const val = Math.max(1, Math.round(+i.value || 0)); try { await saveQueue('update', { id: i.dataset.qprice, toPrice: val }); } catch (e) { alert(e.message); rerender('vender'); } }));
    root.querySelectorAll('[data-qsim]').forEach((b) => (b.onclick = () => runQueueItem(byQ(b.dataset.qsim), true)));
    root.querySelectorAll('[data-qrun]').forEach((b) => (b.onclick = () => runQueueItem(byQ(b.dataset.qrun), false)));
  }

  /* ================= COMPRAR ================= */
  const OPEN_T = (t) => !['vendido', 'cancelado', 'falhou'].includes(t.status);
  async function tradeUpdate(id, patch) { const r = await api('/api/trade', { op: 'update', id, patch }); const i = S.trades.findIndex((t) => t.id === id); if (i >= 0) S.trades[i] = r.trade; return r.trade; }
  const tradeTimers = new Map();
  function scheduleTradeRetry(t, attempt = 1) {
    clearTimeout(tradeTimers.get(t.id));
    if (attempt > 10) { tradeUpdate(t.id, { status: 'comprado', note: 'Comprado, mas não consegui anunciar em 15 min: colete no Correio e use "tentar anunciar".' }).then(() => rerender('comprar')).catch(() => {}); return; }
    tradeTimers.set(t.id, setTimeout(async () => {
      const cur = S.trades.find((x) => x.id === t.id);
      if (!cur || cur.status !== 'anunciando') return;
      const r = await sendCmd('list', { listingId: cur.listingId, nome: cur.nome, itemId: cur.itemId, refino: cur.refino, opcoes: cur.opcoes, cartas: cur.cartas, precoMinor: cur.targetPrice, mailKind: 'compra', allowNudge: !cur.nudged });
      if (r.nudge) { await trackNudge(r.nudge); await tradeUpdate(cur.id, { nudged: true }).catch(() => {}); }
      if (r.ok) { const ls = (r.steps || []).find((x) => x.step === 'anunciar'); await tradeUpdate(cur.id, { status: 'anunciado', newListingId: ls && ls.listingId, listedAt: Date.now(), note: '' }); await refreshMine(); rerender('comprar'); }
      else scheduleTradeRetry(cur, attempt + 1);
    }, 90000));
  }
  async function buyCandidate(o, target) {
    const lab = S.settings.lab;
    const profit = Math.round(target * FEE - o.unit);
    const msg = `COMPRAR (laboratório)\n\n${o.nome}${o.refino ? ' +' + o.refino : ''} · ${optText(o.opcoes) || 'sem runas'}\npor ${z(o.unit)} zeny\n\nDepois: coletar do Correio e anunciar a ${z(target)}.\nLucro esperado se vender: ${z(profit)} (já com a taxa de 5%).\n\nOrçamento do laboratório: ${z(lab.budget)}; posições abertas: ${S.trades.filter(OPEN_T).length}/${lab.maxPositions}.\n\nConfirmar a compra?`;
    if (!confirm(msg)) return;
    const res = await api('/api/trade', { op: 'open', trade: { listingId: o.id, itemId: o.itemId, nome: o.nome, icone: o.icone, refino: o.refino, opcoes: o.opcoes, cartas: o.cartas, buyPrice: o.unit, targetPrice: target, fair: o.fair } });
    if (!res.ok) { alert(res.error); return; }
    const t = res.trade; S.trades.unshift(t); rerender('comprar');
    const r = await sendCmd('buy', { listingId: o.id, itemId: o.itemId, nome: o.nome, refino: o.refino, opcoes: o.opcoes, cartas: o.cartas, expectPrice: o.precoMinor, precoMinor: target, allowNudge: true });
    if (r.nudge) { await trackNudge(r.nudge); await tradeUpdate(t.id, { nudged: true }).catch(() => {}); }
    const bought = (r.steps || []).find((x) => x.step === 'comprar' && x.ok);
    const listed = (r.steps || []).find((x) => x.step === 'anunciar' && x.ok);
    const log = [{ at: Date.now(), ok: !!r.ok, lines: (r.steps || []).map(stepText), error: r.error || null }];
    if (r.ok && listed) await tradeUpdate(t.id, { status: 'anunciado', boughtAt: bought && bought.at, newListingId: listed.listingId, listedAt: Date.now(), log });
    else if (bought) { await tradeUpdate(t.id, { status: 'anunciando', boughtAt: bought.at, log, note: 'Comprado. Esperando o item chegar ao inventário para anunciar (tento a cada 90 s).' }); scheduleTradeRetry(S.trades.find((x) => x.id === t.id)); }
    else await tradeUpdate(t.id, { status: 'falhou', log, note: r.error || 'não comprado' });
    await refreshMine(); rerender('comprar');
  }

  function renderComprar() {
    const v = $('#main');
    const lab = S.settings.lab || {};
    const T = S.trades || [];
    const open = T.filter(OPEN_T), closed = T.filter((t) => t.status === 'vendido');
    const used = open.reduce((x, t) => x + (t.buyPrice || 0), 0), free = Math.max(0, lab.budget - used);
    const closedP = closed.filter((t) => inPeriod(t.soldAt || t.openedAt) && itemOk(t.itemId));
    const realized = sum(closedP, (t) => t.profit);
    const wins = closedP.filter((t) => (t.profit || 0) > 0).length;
    const hold = median(closedP.filter((t) => t.listedAt && t.soldAt).map((t) => t.soldAt - t.listedAt));
    const openF = open.filter((t) => itemOk(t.itemId));
    const atTarget = sum(openF, (t) => (t.targetPrice || 0) * FEE - (t.buyPrice || 0));
    const link = R.gameLink();
    for (const t of T) if (t.status === 'anunciando' && link && !tradeTimers.has(t.id)) scheduleTradeRetry(t);
    const meter = (x, max) => { const r = Math.min(1, x / (max || 1)); return `<div class="meter" role="meter" aria-valuenow="${Math.round(r * 100)}" aria-valuemin="0" aria-valuemax="100"><i class="${r > 0.9 ? 'bad' : r > 0.75 ? 'warn' : ''}" style="width:${(r * 100).toFixed(1)}%"></i></div>`; };
    const posRows = T.filter((t) => itemOk(t.itemId) && (OPEN_T(t) || inPeriod(t.soldAt || t.openedAt)));
    v.innerHTML = `
      ${viewHead('Comprar', 'Laboratório de revenda: compra peças com runas abaixo do valor e anuncia de novo, com teto de orçamento' + filtNote(),
        link ? '<span class="chip good">● ligado ao jogo</span>' : '<span class="chip warn">⚠ sem ligação com o jogo: abra pelo RCI Sync</span>')}
      <div class="kpis">
        <div class="tile"><div class="k">Orçamento em uso</div><div class="v">${zs(used)} <span class="muted small">/ ${zs(lab.budget)}</span></div><div class="s">livre: ${z(free)}</div>${meter(used, lab.budget)}</div>
        <div class="tile"><div class="k">Posições abertas</div><div class="v">${open.length} <span class="muted small">/ ${lab.maxPositions}</span></div><div class="s">capital parado ${zs(sum(openF, (t) => t.buyPrice))}</div>${meter(open.length, lab.maxPositions)}</div>
        ${tile('Lucro realizado', `<span class="${realized > 0 ? 'up' : realized < 0 ? 'down' : ''}">${z(realized)}</span>`, `${closedP.length} revenda(s) · ${esc(periodText())}`)}
        ${tile('Acertos', closedP.length ? pct(wins / closedP.length, false) : '–', `${wins} de ${closedP.length} com lucro`)}
        ${tile('Se vender no alvo', zs(atTarget), 'posições abertas, após a taxa')}
        ${tile('Tempo mediano até vender', dur(hold), 'do anúncio à venda')}
        ${capitalTiles()}
      </div>
      <div class="grid g3">
        ${card('Lucro realizado por dia', 'Revendas do laboratório · clique num dia para filtrar', '<div id="ch-lab-day"></div>')}
        ${card('Lucro por revenda', 'As maiores do período · clique para filtrar pelo item', '<div id="ch-lab-item"></div>')}
      </div>
      ${(() => { const c = S.settings.auto || {}; return `<a class="card pilot-link" href="#/piloto"><b>🤖 Piloto automático: ${!c.on ? 'desligado' : c.dry ? 'só simulando' : 'ligado'}</b><span class="muted small">compras ${c.autoBuy === false ? 'desligadas' : 'automáticas'} · lucro mínimo ${Math.round((c.buyMinRoi ?? 0.9) * 100)}% · ajuste tudo na aba Piloto →</span></a>`; })()}
      ${card('Revisar posições', 'Regras do estudo de 01/12: igualar 0,97× o rival igual ou melhor; 48 h → −15%; 7 dias → sair', skel(120), { id: 'lab-review' })}
      ${card(`Posições <span class="muted small">(${posRows.length})</span>`, 'Abertas sempre aparecem; fechadas só no período', positionsTable(posRows, link), { cls: 'flush' })}
      ${card(`Ofertas do scanner <span class="muted small">(relê os itens mais negociados a cada ${S.settings.scanMin || 10} min)</span>`, '', skel(120), { id: 'lab-deals', act: `<button class="btn ghost sm" id="deal-bell">${typeof Notification !== 'undefined' && Notification.permission === 'granted' ? '🔔 avisos ligados' : '🔔 ligar avisos'}</button>` })}
      ${card('Candidatos agora', 'Do último estudo de runas, dentro dos limites do laboratório', skel(120), { id: 'lab-cands' })}
      <details class="card" id="opps-d"><summary>Todas as oportunidades de revenda</summary><div id="lab-opps"><div class="empty">Abra para carregar.</div></div></details>
      <details class="card"><summary>Limites do laboratório</summary><div class="form">
        <label for="l-budget">Orçamento total (zeny)</label><input type="number" id="l-budget" value="${lab.budget}"><span>Soma do que está comprado e ainda não vendeu.</span>
        <label for="l-max">Máximo de posições abertas</label><input type="number" id="l-max" value="${lab.maxPositions}"><span></span>
        <label for="l-per">Preço máximo por item</label><input type="number" id="l-per" value="${lab.maxPerItem}"><span></span>
        <label for="l-st">Giro mínimo do item</label><input type="number" step="0.05" id="l-st" value="${lab.minSellThrough}"><span>vendas ÷ (vendas + anúncios); 0,3 = 30%</span>
        <label for="l-mg">Margem mínima (%)</label><input type="number" id="l-mg" value="${lab.minMarginPct}"><span>lucro depois da taxa ÷ preço de compra</span>
        <label for="l-rd">Procura mínima das runas</label><input type="number" step="0.05" id="l-rd" value="${lab.minRuneDemand ?? 0.4}"><span>0,4 = pelo menos 40% do estoque com essa runa não está parado há 3+ dias</span>
        <label for="l-age">Idade máxima do anúncio (h)</label><input type="number" id="l-age" value="${lab.maxAgeHours ?? 24}"><span>só anúncios recentes (os parados há dias costumam ter um motivo)</span>
      </div><p><button class="btn primary" id="l-save">Salvar limites</button></p></details>`;
    // charts
    const days = dayList(closed.at(-1)?.soldAt);
    const dm = new Map(days.map((d) => [d, { p: 0, n: 0 }]));
    for (const t of closed) if (itemOk(t.itemId) && t.soldAt) { const g = dm.get(dayKey(t.soldAt)); if (g) { g.p += t.profit || 0; g.n++; } }
    Charts.columns($('#ch-lab-day'), days.map((d) => { const g = dm.get(d); return { key: d, label: dayLabel(d), v: Math.max(0, g.p), tip: Charts.head(esc(dayLong(d))) + Charts.row(null, z(g.p) + ' zeny', 'lucro') + `<div class="tt-s">${g.n} revenda(s)</div>` }; }),
      { onClick: (d) => setF('d', d.key), selKey: F.d, empty: 'Nenhuma revenda no período.' });
    const topT = closed.filter((t) => inPeriod(t.soldAt || t.openedAt) && (!F.cat || catOf(t.itemId) === F.cat)).sort((a, b) => (b.profit || 0) - (a.profit || 0)).slice(0, 10);
    Charts.hbars($('#ch-lab-item'), topT.map((t) => ({ key: String(t.itemId), label: t.nome + (optText(t.opcoes) ? ' · ' + optText(t.opcoes) : ''), values: [Math.max(0, t.profit || 0)],
      tip: Charts.head(esc(t.nome)) + Charts.row(null, z(t.profit) + ' zeny', 'lucro') + `<div class="tt-s">${esc(optText(t.opcoes) || 'sem runas')}<br>comprado ${z(t.buyPrice)} · vendido ${z(t.net)} líquido${t.listedAt && t.soldAt ? ' · ' + dur(t.soldAt - t.listedAt) : ''}</div>` })),
      { onClick: (r) => setF('item', r.key), selKey: F.item, labelW: 200, empty: 'Nenhuma revenda no período.' });
    $('#l-save').onclick = async () => { const r = await api('/api/settings', { lab: { budget: +$('#l-budget').value, maxPositions: +$('#l-max').value, maxPerItem: +$('#l-per').value, minSellThrough: +$('#l-st').value, minMarginPct: +$('#l-mg').value, maxAgeHours: +$('#l-age').value, minRuneDemand: +$('#l-rd').value } }); S.settings = r.settings; toast('Limites salvos ✓'); rerender('comprar'); };
    $('#deal-bell').onclick = async () => { if (typeof Notification !== 'undefined') await Notification.requestPermission(); rerender('comprar'); };
    v.querySelectorAll('[data-tretry]').forEach((b) => (b.onclick = async () => { const t = S.trades.find((x) => x.id === b.dataset.tretry); await tradeUpdate(t.id, { status: 'anunciando', note: 'tentando anunciar…' }); scheduleTradeRetry({ ...t, status: 'anunciando' }); rerender('comprar'); }));
    $('#opps-d').ontoggle = (e) => { if (e.target.open) renderOppsList(); };
    renderDeals(); renderReview(); renderAuto(); renderCands();
  }
  function positionsTable(T, link) {
    if (!T.length) return '<div class="empty">Nenhuma posição para este filtro.</div>';
    return `<div class="tw tall"><table><thead><tr><th>Item</th><th class="num">Comprado</th><th class="num">Anunciado a</th><th>Situação</th><th class="num">Resultado</th><th class="num">Desde</th><th></th></tr></thead><tbody>
      ${T.map((t) => `<tr class="click" data-item="${t.itemId}"><td>${itemCell(t.nome, t.icone, t)}${t.auto ? ' <span class="chip acc">piloto</span>' : ''}</td><td class="num">${z(t.buyPrice)}</td><td class="num">${z(t.targetPrice)}</td>
        <td><span class="chip ${t.status === 'vendido' ? 'good' : t.status === 'falhou' || t.status === 'cancelado' ? 'bad' : 'warn'}">${t.status === 'vendido' ? '✓ ' : t.status === 'falhou' ? '✕ ' : ''}${esc(t.status)}</span>${t.note ? `<div class="small muted" style="max-width:340px;white-space:normal">${esc(t.note)}</div>` : ''}</td>
        <td class="num ${t.profit > 0 ? 'up' : t.profit < 0 ? 'down' : ''}">${t.status === 'vendido' ? (t.profit > 0 ? '+' : '') + z(t.profit) : '–'}</td><td class="num">${dur(Date.now() - t.openedAt)}</td>
        <td>${t.status === 'comprado' ? `<button class="btn ghost sm" data-tretry="${esc(t.id)}" ${link ? '' : 'disabled'}>tentar anunciar</button>` : ''}</td></tr>`).join('')}
    </tbody></table></div>`;
  }
  async function renderDeals() {
    const box = $('#lab-deals'); if (!box) return;
    const body = box.querySelector('.card-h').nextElementSibling || box;
    const r = await cached('deals', 20000, () => api('/api/deals')).catch(() => null);
    if (!$('#lab-deals')) return;
    const out = (html) => { box.querySelectorAll(':scope > :not(.card-h)').forEach((n) => n.remove()); box.insertAdjacentHTML('beforeend', html); };
    if (!r) { out('<div class="empty">Sem resposta do servidor.</div>'); return; }
    const lab = S.settings.lab || {}, T = S.trades || [], link = R.gameLink();
    const mineIds = new Set(T.map((t) => t.listingId));
    const ds = ui.dealSort || (ui.dealSort = { k: 'score', asc: false });
    const dkey = { score: (d) => d.score || d.profit, price: (d) => (d.kind === 'fung' ? d.cost : d.price), resale: (d) => d.resale, profit: (d) => d.profit, roi: (d) => d.roi, at: (d) => d.at };
    const openAll = r.list.filter((d) => d.status === 'aberta' && Date.now() - d.at < 6 * 36e5 && !mineIds.has(d.id)).sort((x, y) => (y.score || y.profit) - (x.score || x.profit)).slice(0, 40)
      .sort((x, y) => { const a = dkey[ds.k](x) ?? 0, b = dkey[ds.k](y) ?? 0; return ds.asc ? a - b : b - a; });
    const sh = (k, label, num = true, title = '') => `<th class="${num ? 'num' : ''}"><button class="th-sort ${ds.k === k ? 'on' : ''}" data-dsort="${k}" title="${title || 'ordenar'}">${label}${ds.k === k ? (ds.asc ? ' ▲' : ' ▼') : ''}</button></th>`;
    const open = openAll.filter((d) => itemOk(d.itemId));
    const gone = r.list.filter((d) => d.status === 'sumiu' && d.goneAt);
    const gMed = median(gone.map((d) => d.goneAt - d.at));
    const used = T.filter(OPEN_T).reduce((x, t) => x + (t.buyPrice || 0), 0), free = Math.max(0, lab.budget - used);
    const last = r.lastScan ? `Última leitura: ${dt(r.lastScan.at)} · ${r.lastScan.gear} equipamentos + ${r.lastScan.fung} cartas/consumíveis.` : 'O scanner ainda não rodou: abra pelo RCI Sync.';
    const why = (d) => d.kind === 'fung'
      ? `${d.qty} un. a partir de ${zs(d.price)} · média 3 dias ${zs(d.vwap)} · ${d.perDay} un/dia`
      : `${esc(d.how)}${d.cheapest ? ` (${zs(d.cheapest)}, ${d.rivals} rival${d.rivals === 1 ? '' : 'is'})` : ''}${d.fair ? ` · modelo ${zs(d.fair)}` : ''}`;
    out(`${open.length ? `<div class="tw"><table><thead><tr>${sh('score', 'Item', false, 'ordenar pela pontuação do scanner (padrão)')}${sh('price', 'Pede')}${sh('resale', 'Revenda ~')}${sh('profit', 'Lucro após taxa')}${sh('roi', 'Margem')}<th>Por quê</th>${sh('at', 'Achado há', true, 'mais recentes primeiro')}<th></th></tr></thead><tbody>
      ${open.map((d, i) => `<tr><td>${itemCell(d.nome, d.icone, d, d.itemId)}${d.qty > 1 ? ` <b>x${d.qty}</b>` : ''}</td><td class="num">${z(d.kind === 'fung' ? d.cost : d.price)}</td><td class="num">${z(d.resale)}${d.qty > 1 ? '/un' : ''}</td>
        <td class="num up">${z(d.profit)}</td><td class="num">${pct(d.roi)}</td><td class="small muted" style="max-width:360px;white-space:normal"><span class="chip ${d.tier === 'A' ? 'good' : 'warn'}" title="${d.tier === 'A' ? '2+ anúncios iguais ou melhores pedem mais: revender logo abaixo deles' : 'só o modelo de runas diz (ninguém vende igual): margem exigida maior'}">${d.tier === 'A' ? 'A · rivais' : 'B · modelo'}</span> ${why(d)}</td><td class="num">${dur(Date.now() - d.at)}</td>
        <td>${d.kind === 'gear' ? `<button class="btn primary sm" data-dbuy="${i}" ${link && d.price <= Math.min(lab.maxPerItem, free) ? '' : 'disabled'} title="${d.price > Math.min(lab.maxPerItem, free) ? 'acima do limite do laboratório' : ''}">comprar</button>` : '<span class="small muted">comprar no jogo</span>'}</td></tr>`).join('')}</tbody></table></div>`
      : `<div class="empty">${openAll.length ? 'Nenhuma oferta aberta para este filtro.' : 'Nenhuma oferta aberta agora.'}</div>`}
      <p class="muted small">${last} ${gone.length ? `${gone.length} oferta(s) já sumiram do mercado, em mediana ${dur(gMed)} depois de achadas: é o tempo que outros compradores levam.` : ''} Equipamento: revenda = logo abaixo do rival igual ou melhor mais barato à venda agora. Cartas/consumíveis: anúncios 10%+ abaixo da média de venda dos últimos 3 dias, só a quantidade que o mercado absorve em ~6 h.</p>`);
    box.querySelectorAll('[data-dsort]').forEach((b) => (b.onclick = () => { const k = b.dataset.dsort; if (ds.k === k) ds.asc = !ds.asc; else { ds.k = k; ds.asc = false; } renderDeals(); }));
    box.querySelectorAll('[data-dbuy]').forEach((b) => (b.onclick = () => { const d = open[+b.dataset.dbuy];
      buyCandidate({ id: d.id, itemId: d.itemId, nome: d.nome, icone: d.icone, refino: d.refino, opcoes: d.opcoes, cartas: d.cartas, unit: d.price, precoMinor: d.precoMinor, fair: d.resale }, niceDown(d.resale)); }));
    paintHeader();
  }
  const fillCard = (id, html) => { const box = $('#' + id); if (!box) return null; box.querySelectorAll(':scope > :not(.card-h)').forEach((n) => n.remove()); box.insertAdjacentHTML('beforeend', html); return box; };
  function reviewPositions(live) {
    const T = (S.trades || []).filter((t) => t.status === 'anunciado' && t.newListingId);
    const ours = new Set([...(S.listings || []).map((l) => l.id), ...(S.trades || []).flatMap((t) => [t.newListingId, t.listingId])]);
    return T.map((t) => {
      const age = Date.now() - (t.listedAt || t.boughtAt || t.openedAt), held = Date.now() - (t.boughtAt || t.openedAt);
      const price = t.targetPrice, floor = Math.ceil((t.buyPrice || 0) / 0.95 / 1000) * 1000;
      const L = live && live[t.itemId];
      const riv = L ? L.filter((a) => !ours.has(a.id) && (a.qtd || 1) === 1 && (a.refino || 0) >= (t.refino || 0) && atLeastAsGood(a.opcoes, t.opcoes)).map((a) => a.precoMinor) : null;
      const cheapest = riv && riv.length ? Math.min(...riv) : null;
      let act = 'manter', to = null, why;
      if (held > 7 * DAY) { to = Math.max(floor, niceDown(price * 0.7)); act = 'sair'; why = '7 dias desde a compra: sair'; }
      else if (cheapest != null && price >= cheapest) { to = niceDown(cheapest * 0.97); act = to >= floor ? 'igualar' : 'decidir'; why = `rival igual ou melhor a ${zs(cheapest)}${to < floor ? ' (abaixo do seu custo)' : ''}`; }
      else if (age > 2 * DAY) { to = niceDown(price * 0.85); act = to >= floor ? 'cortar' : 'decidir'; why = '48 h anunciado sem vender: corte de 15%'; }
      else why = cheapest != null ? `já é o mais barato (rival a ${zs(cheapest)})` : riv ? 'nenhum rival igual ou melhor' : age < DAY ? 'anunciado há menos de 24 h' : 'rivais ainda não conferidos';
      if (to != null && to >= price) { act = 'manter'; to = null; }
      return { t, age, price, floor, cheapest, rivals: riv ? riv.length : null, act, to, why };
    }).sort((a, b) => (a.act === 'manter') - (b.act === 'manter') || b.age - a.age);
  }
  async function renderReview() {
    if (!$('#lab-review')) return;
    const link = R.gameLink();
    if (ui.reviewWanted && link) {
      ui.reviewWanted = false;
      const T = (S.trades || []).filter((t) => t.status === 'anunciado').sort((a, b) => (a.listedAt || 0) - (b.listedAt || 0));
      const ids = [...new Set(T.map((t) => t.itemId))].slice(0, 10);   // oldest listings first
      fillCard('lab-review', `<div class="empty">Lendo os rivais de ${ids.length} itens no jogo…</div>`);
      const r = await sendCmd('peek', { itemIds: ids });
      ui.review = { at: Date.now(), live: (r && r.live) || {} };
    }
    const fresh = ui.review && Date.now() - ui.review.at < 30 * 60000;
    const rows = reviewPositions(fresh ? ui.review.live : null).filter((x) => itemOk(x.t.itemId));
    const inQueue = new Set((S.queue || []).filter((q) => !/relistado|retirado|limpo|vendido|erro/.test(q.status)).map((q) => q.id));
    const todo = rows.filter((x) => x.act !== 'manter');
    const chip = { manter: 'good', igualar: 'warn', cortar: 'warn', sair: 'bad', decidir: 'bad' };
    const box = fillCard('lab-review', `<p class="small muted" style="margin-top:0">${fresh ? `Rivais lidos no jogo há ${dur(Date.now() - ui.review.at)}.` : 'Rivais ainda não lidos: sem isso só as regras de tempo valem.'}
        ${link ? `<button class="btn ghost sm" id="rev-read">revisar agora (lê até 10 itens no jogo)</button>` : '<span class="chip warn">⚠ sem ligação com o jogo</span>'}
        ${todo.length ? `· <b>${todo.length}</b> pede(m) ação` : '· nada a fazer'}</p>
      ${rows.length ? `<div class="tw"><table><thead><tr><th>Item</th><th class="num">Custo</th><th class="num">Anunciado a</th><th class="num">Há</th><th class="num">Rival mais barato</th><th>Proposta</th><th></th></tr></thead><tbody>
      ${rows.map((x, i) => `<tr><td>${itemCell(x.t.nome, x.t.icone, x.t, x.t.itemId)}</td><td class="num">${z(x.t.buyPrice)}</td><td class="num">${z(x.price)}</td><td class="num">${dur(x.age)}</td>
        <td class="num">${x.cheapest != null ? z(x.cheapest) + ` <span class="muted small">(${x.rivals})</span>` : x.rivals === 0 ? '—' : '?'}</td>
        <td><span class="chip ${chip[x.act]}">${x.act}${x.to ? ' → ' + z(x.to) : ''}</span><div class="small muted" style="max-width:300px;white-space:normal">${esc(x.why)}${x.act === 'decidir' ? ` · piso (custo) ${z(x.floor)}` : ''}</div></td>
        <td>${x.to && x.act !== 'manter' ? (inQueue.has(x.t.newListingId) ? '<span class="small muted">na fila</span>' : `<button class="btn primary sm" data-rev="${i}">pôr na fila</button>`) : ''}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">Nenhuma posição anunciada.</div>'}
      <p class="muted small">"Pôr na fila" manda para a fila de reprecificação (seção Vender), onde você executa.</p>`);
    if (!box) return;
    const rb = $('#rev-read'); if (rb) rb.onclick = () => { ui.reviewWanted = true; renderReview(); };
    box.querySelectorAll('[data-rev]').forEach((b) => (b.onclick = async () => {
      const x = rows[+b.dataset.rev], t = x.t;
      await saveQueue('add', { id: t.newListingId, nome: t.nome, itemId: t.itemId, refino: t.refino || 0, opcoes: t.opcoes || [], cartas: t.cartas || [], quantidade: 1, icone: t.icone,
        fromPrice: x.price, toPrice: x.to, action: 'reprice', status: 'na fila', log: [] }).catch((e) => alert(e.message));
      toast('Na fila de reprecificação (Vender)'); renderReview();
    }));
  }
  function autoMap(r) {
    const c = r.cfg, lab = S.settings.lab || {};
    const d0 = new Date(); d0.setUTCHours(0, 0, 0, 0);
    const done = r.log.filter((e) => e.kind === 'feito' && e.at >= d0.getTime()).flatMap((e) => (e.results || []).filter((x) => x.ok));
    const n = (t) => done.filter((x) => x.type === t).length;
    const last = r.log.find((e) => e.kind !== 'plano' && e.kind !== 'ajuste') || {}, lastActs = last.actions || last.results || [];
    const hot = (types) => lastActs.some((x) => types.includes(x.type)) && Date.now() - (last.at || 0) < 2 * 36e5;
    const st = (i, then) => `<div class="st"><i>${i}</i><span>${then}</span></div>`;
    const state = !c.on ? 'desligado' : c.dry ? 'só simulando' : 'ligado';
    return `<div class="amap">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><line x1="50" y1="50" x2="20" y2="18" class="${hot(['buy', 'listbuy']) ? 'hot' : ''}"/><line x1="50" y1="50" x2="80" y2="18" class="${hot(['reprice', 'pull']) ? 'hot' : ''}"/><line x1="50" y1="50" x2="20" y2="82" class="${hot(['list']) ? 'hot' : ''}"/><line x1="50" y1="50" x2="80" y2="82"/></svg>
      <div class="core"><b>🤖 Piloto</b><small>${state}<br>a cada ~${c.everyMin} min<br>ou quando o scanner<br>acha uma oferta</small></div>
      <div class="br tl ${hot(['buy', 'listbuy']) ? 'hot' : ''}"><h4>🛒 Comprar <span>hoje: ${n('buy')}/${c.maxBuysDay}</span></h4>
        ${st('1', 'o scanner acha uma oferta <b>nova</b> (até 30 min)')}
        ${st('2', 'equipamento com stat forte (ATQ, ATQm, Crít, Conj, ASPD) e lucro ≥ <b>100%</b> (com rivais) ou ≥ <b>90%</b> (só modelo); carta/consumível: 10%+ abaixo da média de 3 dias')}
        ${st('3', `cabe no orçamento: ${zs(lab.budget)} no total, ${zs(lab.maxPerItem)} por peça, ${lab.maxPositions} posições, ${zs(c.maxSpendDay)} e ${c.maxBuysDay} compras por dia`)}
        ${st('→', '<span class="t">compra, coleta no Correio e anuncia no preço de revenda</span>')}
        ${c.autoBuy ? '' : st('✖', '<span class="no">compras automáticas desligadas</span>')}</div>
      <div class="br tr ${hot(['reprice', 'pull']) ? 'hot' : ''}"><h4>🏷️ Meus anúncios <span>hoje: ${n('reprice')} corte(s)</span></h4>
        ${st('se', 'há um igual ou melhor <b>mais barato</b> → <span class="t">igualar a 0,97× dele</span>')}
        ${st('se', '<b>48 h</b> sem vender → <span class="t">−15%</span> (consumível comprado: −10%)')}
        ${st('se', 'peça do laboratório com <b>7 dias</b> → <span class="t">ponto de equilíbrio</span>')}
        ${st('✖', '<span class="no">nunca abaixo do piso</span>: custo ÷ 0,95, ou metade do valor do modelo')}
        ${st('↺', 'anúncio provisório destravado → retirar')}</div>
      <div class="br bl ${hot(['list']) ? 'hot' : ''}"><h4>🎒 Sua mochila <span>hoje: ${n('list')} anúncio(s)</span></h4>
        ${st('só', '<b>equipamento</b>; consumível só se o piloto comprou para revender')}
        ${st('🔒', 'marcado <b>manter</b> → nunca vende · <b>NPC ✓</b> → não anuncia')}
        ${st('se', `vale ≥ <b>${zs(c.minNet)}</b> líquido, ou marcado <b>vender!</b> → <span class="t">anuncia a 0,85× o valor ou logo abaixo do rival</span>`)}
        ${st('…', `só se sobrar vaga: deixa ${c.keepFree} das 50 livres`)}</div>
      <div class="br brr"><h4>🛡️ Limites <span>hoje: ${r.today}/${c.maxDay} ações</span></h4>
        ${st('⏸', 'só roda com a sessão do mercado ativa (você jogando)')}
        ${st('≤', `${c.maxReprice} cortes e ${c.maxList} anúncios por ciclo · ${c.maxDay} ações por dia`)}
        ${st('≤', '150 leituras por hora ao jogo, com intervalos aleatórios')}
        ${st('✖', '<span class="no">nunca mexe</span> em itens travados nem nas Moedas de MVP')}</div>
    </div>`;
  }
  async function renderAuto() {
    if (!$('#lab-auto')) return;
    const r = await api('/api/auto').catch(() => null);
    if (!$('#lab-auto')) return;
    if (!r) { fillCard('lab-auto', '<div class="empty">Sem resposta do servidor.</div>'); return; }
    const c = r.cfg, flags = Object.values(r.flags || {});
    const kind = { simulado: 'warn', plano: '', feito: 'good' };
    const actTxt = (a) => `${{ reprice: a.to > a.from ? 'subir' : 'baixar', list: 'anunciar', pull: 'retirar', buy: 'comprar', listbuy: 'anunciar compra' }[a.type] || a.type} ${esc(a.nome || '')}${a.to ? ' a ' + z(a.to) : ''}${a.from ? ' (era ' + z(a.from) + ')' : ''}${a.ok === false ? ' ✖ ' + esc(a.error || '') : a.ok ? ' ✔' : ''}${a.why ? ` <span class="muted">· ${esc(a.why)}</span>` : ''}`;
    const box = fillCard('lab-auto', `<div class="toolbar">
        <span class="chip ${c.on ? (c.dry ? 'warn' : 'good') : ''}">${c.on ? (c.dry ? '◐ ligado · só simulação' : '● ligado') : '○ desligado'}</span>
        <button class="btn ${c.on && !c.dry ? '' : 'primary'} sm" data-auto-set="${c.on && !c.dry ? 'off' : 'on'}">${c.on && !c.dry ? 'desligar' : 'ligar de verdade'}</button>
        <button class="btn ghost sm" data-auto-set="${c.on && c.dry ? 'off' : 'dry'}">${c.on && c.dry ? 'parar simulação' : 'só simular'}</button>
        <button class="btn sm ${c.fast !== false ? 'primary' : 'ghost'}" data-auto-fast="${c.fast !== false ? 'off' : 'on'}" title="Reprecifica todos os seus anúncios de equipamento para vender em ~48 h: 0,85× o valor, abaixo do rival igual ou melhor, −12% a cada 24 h sem vender. Sobe os que estão bem abaixo do valor quando há vendas iguais. Piso: seu mínimo de mercado (${zs(S.settings?.bag?.listMin || 400000)}); compras do piloto: custo ÷ 0,95.">⚡ venda rápida 48 h: ${c.fast !== false ? 'ligada' : 'desligada'}</button>
        <label class="muted small">reprecificar até <select data-auto-maxrep>${[4, 6, 8, 12].map((n) => `<option ${n === c.maxReprice ? 'selected' : ''}>${n}</option>`).join('')}</select> por ciclo</label>
        <span class="muted small">a cada ~${c.everyMin} min · até ${c.maxReprice} cortes e ${c.maxList} anúncios novos por vez · máx. ${c.maxDay} ações/dia (hoje ${r.today}) · deixa ${c.keepFree} vagas livres · ${flags.filter((f) => f === 'manter').length} item(ns) marcado(s) "manter"</span></div>
      ${autoMap(r)}
      <p class="muted small">Marque itens na Mochila clicando na etiqueta (automático → manter → vender → NPC). Ligar/desligar vale a partir do próximo ciclo.</p>
      <details><summary class="muted small" style="cursor:pointer">Registro do piloto (${r.log.length})</summary>
      ${r.log.length ? `<div class="tw mid"><table><tbody>${r.log.slice(0, 30).map((e) => `<tr><td class="num small nowrap">${dt(e.at)}</td><td><span class="chip ${kind[e.kind] || ''}">${e.kind}</span></td>
        <td class="small" style="white-space:normal">${(e.actions || e.results || []).map(actTxt).join('<br>') || (e.text ? esc(e.text) : '<span class="muted">nada a fazer</span>')}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">Ainda não rodou.</div>'}</details>`);
    box.querySelectorAll('[data-auto-fast]').forEach((b) => (b.onclick = async () => { const r2 = await api('/api/settings', { auto: { fast: b.dataset.autoFast === 'on' } }); S.settings = r2.settings; renderAuto(); }));
    box.querySelectorAll('[data-auto-maxrep]').forEach((sel) => (sel.onchange = async () => { const r2 = await api('/api/settings', { auto: { maxReprice: +sel.value } }); S.settings = r2.settings; renderAuto(); }));
    box.querySelectorAll('[data-auto-set]').forEach((b) => (b.onclick = async () => {
      const m = b.dataset.autoSet;
      const next = { ...c, on: m !== 'off', dry: m === 'dry' };
      if (m === 'on' && !confirm('Ligar o piloto automático de verdade?\n\nEle vai baixar preços e anunciar itens da sua mochila sozinho, seguindo as regras acima, até ' + c.maxDay + ' ações por dia. Itens travados, as Moedas de MVP e o que você marcar "manter" nunca são tocados. Nada é comprado.\n\nVale a partir do próximo clique no RCI Sync.')) return;
      const r2 = await api('/api/settings', { auto: next }); S.settings = r2.settings; renderAuto();
    }));
  }
  async function renderCands() {
    if (!$('#lab-cands')) return;
    const lab = S.settings.lab || {}, T = S.trades || [], link = R.gameLink();
    const open = T.filter(OPEN_T);
    const used = open.reduce((x, t) => x + (t.buyPrice || 0), 0), free = Math.max(0, lab.budget - used);
    const ops = await cached('opps', 5 * 60000, () => api('/api/opportunities')).catch(() => []);
    if (!$('#lab-cands')) return;
    const maxAge = (lab.maxAgeHours ?? 24) * 36e5;
    const cands = ops.filter((o) => (o.qtd || 1) === 1 && o.unit <= Math.min(lab.maxPerItem, free) && o.sellThrough >= lab.minSellThrough && o.confidence !== 'baixa' && !T.some((t) => t.listingId === o.id && OPEN_T(t))
        && (!o.criadaEm || Date.now() - o.criadaEm <= maxAge)
        && (o.runeDemand == null || o.runeDemand >= (lab.minRuneDemand ?? 0.4)) && itemOk(o.itemId))
      // resale target = the lower of the model's fair value and the item's real 7-day average sale
      .map((o) => { const real = byId.get(o.itemId)?.media7DiasMinor || null; const target = niceDown(real ? Math.min(o.fair, real) : o.fair); const profit = target * FEE - o.unit; return { ...o, real, target, profitT: profit, margin: profit / o.unit }; })
      .filter((o) => o.margin * 100 >= lab.minMarginPct)
      .sort((a, b) => b.profitT * b.sellThrough - a.profitT * a.sellThrough).slice(0, 25);
    let checked = false;
    if (link && cands.length && ui.peekWanted) {
      ui.peekWanted = false;
      fillCard('lab-cands', '<div class="empty">Conferindo no jogo quais ainda estão à venda…</div>');
      const r = await sendCmd('peek', { itemIds: [...new Set(cands.map((o) => o.itemId))].slice(0, 10) });
      if (r.ok && r.live) ui.peek = { at: Date.now(), live: r.live };
    }
    if (ui.peek && Date.now() - ui.peek.at < 10 * 60000) {
      checked = true;
      for (let k = cands.length - 1; k >= 0; k--) {
        const live = ui.peek.live[cands[k].itemId];
        if (!live) { cands[k].unchecked = true; continue; }
        const now = live.find((x) => x.id === cands[k].id);
        if (!now || (now.status && now.status !== 'ATIVA') || now.precoMinor !== cands[k].precoMinor) cands.splice(k, 1);
      }
    }
    cands.splice(15);
    const full = open.length >= lab.maxPositions;
    const box = fillCard('lab-cands', cands.length ? `<div class="tw"><table><thead><tr><th>Item</th><th class="num">Pede</th><th class="num">Anunciar a</th><th class="num">Lucro após taxa</th><th class="num">Margem</th><th class="num">Giro</th><th class="num">Revenda ~</th><th class="num" title="há quanto tempo este anúncio está à venda sem ninguém comprar">Anunciado há</th><th class="num" title="procura da melhor runa da peça neste slot">Procura das runas</th><th>Base do valor</th><th></th></tr></thead><tbody>
      ${cands.map((o, i) => `<tr><td>${itemCell(o.nome || '#' + o.itemId, o.icone, o, o.itemId)}${o.unchecked ? ' <span class="chip">?</span>' : ''}</td><td class="num">${z(o.unit)}</td><td class="num">${z(o.target)}</td>
        <td class="num up">${z(o.profitT)}</td><td class="num">${pct(o.margin)}</td><td class="num">${pct(o.sellThrough, false)}</td><td class="num">${o.h0 ? dur(DAY / o.h0) : '–'}</td><td class="num">${o.criadaEm ? dur(Date.now() - o.criadaEm) : '–'}</td><td class="num ${o.runeDemand < 0.5 ? 'down' : o.runeDemand > 0.7 ? 'up' : ''}">${o.runeDemand == null ? '–' : pct(o.runeDemand, false)}</td>
        <td class="small muted">${o.real && o.target <= o.real ? `média real de venda (${zs(o.real)})` : 'modelo · ' + o.confidence}<div>justo do modelo: ${zs(o.fair)}</div></td>
        <td><button class="btn primary sm" data-buy="${i}" ${link && !full ? '' : 'disabled'}>comprar</button></td></tr>`).join('')}</tbody></table></div>
      <p class="small ${checked ? 'up' : 'down'}">${checked ? `✓ Conferido no jogo há ${dur(Date.now() - ui.peek.at)}${cands.some((o) => o.unchecked) ? ' (os marcados "?" não foram conferidos)' : ''}.` : '⚠ Ainda não conferido no jogo: podem já ter sido vendidos.'}
        ${link ? '<button class="btn ghost sm" id="lab-peek">conferir no jogo (até 10 itens)</button>' : ''}</p>
      <p class="muted small">Filtrado pelos seus limites: só peças únicas até ${z(Math.min(lab.maxPerItem, free))}, giro ≥ ${pct(lab.minSellThrough, false)}, margem ≥ ${lab.minMarginPct}%, anunciado há no máximo ${lab.maxAgeHours ?? 24} h. "Anunciar a" = o menor entre o valor justo do modelo e a média real de venda do item nos últimos 7 dias.</p>`
      : `<div class="empty">Nenhum candidato dentro dos limites agora${full ? ' (limite de posições atingido)' : ''}. Os candidatos vêm do estudo de runas do último sync.</div>`);
    if (!box) return;
    box.querySelectorAll('[data-buy]').forEach((b) => (b.onclick = () => buyCandidate(cands[+b.dataset.buy], cands[+b.dataset.buy].target)));
    const pk = $('#lab-peek'); if (pk) pk.onclick = () => { ui.peekWanted = true; renderCands(); };
  }
  async function renderOppsList() {
    const el = $('#lab-opps'); if (!el) return;
    el.innerHTML = skel(160);
    const ops = await cached('opps', 5 * 60000, () => api('/api/opportunities')).catch(() => null);
    if (!$('#lab-opps')) return;
    if (!ops) { el.innerHTML = '<div class="empty">Sem resposta do servidor.</div>'; return; }
    const list = ops.filter((o) => itemOk(o.itemId));
    if (!list.length) { el.innerHTML = '<div class="empty">Nada aqui. Precisa de um estudo de runas completo (vem no próximo sync).</div>'; return; }
    el.innerHTML = `<p class="muted small" style="margin-top:0">Anúncios com runas pedindo bem menos que o valor justo, só de itens que vendem (≥2 vendas/semana). Ordenado por lucro × giro. O modelo erra: confira o item no jogo antes de comprar.</p>
      <div class="tw tall"><table><thead><tr><th>Item</th><th class="num">Pede</th><th class="num">Valor justo</th><th class="num">Lucro após taxa</th><th class="num">Retorno</th><th>Confiança</th><th class="num">Giro</th><th class="num">Vendas 7d</th><th class="num">Revenda esperada</th></tr></thead><tbody>
      ${list.slice(0, 80).map((o) => `<tr class="click" data-item="${o.itemId}"><td>${itemCell(o.nome || '#' + o.itemId, o.icone, o)}</td><td class="num">${z(o.unit)}</td><td class="num">${z(o.fair)}</td><td class="num up">${z(o.profit)}</td><td class="num">${pct(o.roi)}</td><td class="small">${o.confidence}${o.bySales ? ' <span class="chip warn" title="limitado pelas vendas reais">vendas</span>' : ''}${o.bySubstitute ? ` <span class="chip warn" title="limitado por ${esc(o.bySubstitute.nome)}">substituto</span>` : ''}</td><td class="num">${pct(o.sellThrough, false)}</td><td class="num">${o.vendas7d ?? '–'}</td><td class="num">${o.h0 ? '~' + dur(DAY / o.h0) : '–'}</td></tr>`).join('')}
    </tbody></table></div>`;
  }

  /* ================= MERCADO ================= */
  function renderMercado() {
    const sub = route.sub || 'geral';
    const nav = `<nav class="subnav" aria-label="Mercado">${Object.entries(SUBS).map(([k, l]) => `<a href="${hashFor({ view: 'mercado', sub: k, i: null })}" class="${k === sub ? 'on' : ''}" ${k === sub ? 'aria-current="page"' : ''}>${l}</a>`).join('')}</nav>`;
    const v = $('#main');
    if (!I && sub !== 'ia') { v.innerHTML = viewHead('Mercado', '') + nav + '<div class="empty">Carregando dados do mercado…</div>'; return; }
    ({ geral: mGeral, itens: mItens, runas: mRunas, inflacao: mInfla, ia: mIA })[sub](v, nav);
  }
  const gearTape = () => (I.tape || []).filter((t) => GEAR.includes(t.cat));
  function mGeral(v, nav) {
    const T = I.tape || [];
    const base = (t) => (!F.item || String(t.id) === F.item) && (!F.cat || t.cat === F.cat);
    const pool = F.cat || F.item ? T.filter(base) : gearTape();   // without a filter: equipment (as in the study)
    const bandOk = (t) => F.band == null || bandOf(t.unit) === +F.band;
    const inP = pool.filter((t) => inPeriod(t.at) && bandOk(t));
    const zz = (xs) => sum(xs, (t) => t.unit * t.count);
    const above = inP.filter((t) => t.unit >= MIN);
    const items = S.items.filter((i) => i.moeda === 'ZENY' && (i.lastSeen || 0) >= Date.now() - 2 * DAY && (!F.cat || i.categoria === F.cat));
    const vol7 = sum(items, (i) => (i.vendas7Dias || 0) * (i.media7DiasMinor || 0));
    const nDays = new Set(inP.map((t) => dayKey(t.at))).size || 1;
    const scope = F.cat || F.item ? 'do filtro' : 'de equipamento';
    v.innerHTML = `${viewHead('Mercado', `O mercado inteiro: vendas detectadas pela vigia (últimos 14 dias) e o movimento de 7 dias do jogo${filtNote()}`)}${nav}
      <div class="kpis">
        ${tile('Movimento do mercado (7d)', zs(vol7), `${items.filter((i) => i.vendas7Dias).length} itens com venda${F.cat ? ' · ' + catName(F.cat) : ''}`)}
        ${tile(`Vendas ${scope} detectadas`, z(inP.length), `${nDays} dias · ~${Math.round(inP.length / nDays)}/dia · ${esc(periodText())}`)}
        ${tile(`Vendas ≥ ${zs(MIN)}`, inP.length ? pct(above.length / inP.length, false) : '–', `${above.length} vendas`)}
        ${tile(`Zeny em vendas ≥ ${zs(MIN)}`, zz(inP) ? pct(zz(above) / zz(inP), false) : '–', `${zs(zz(above))} de ${zs(zz(inP))}`)}
      </div>
      ${card(`Zeny vendido por dia <span class="muted small">(${scope})</span>`, `Separado pelo seu mínimo de mercado (${zs(MIN)}) · clique num dia para filtrar`, `${Charts.legend([{ name: `vendas ≥ ${zs(MIN)}`, color: C1 }, { name: `vendas < ${zs(MIN)}`, color: C4 }])}<div id="ch-mday"></div>`)}
      <div class="grid g2" style="margin-top:16px">
        ${card('Vendas por faixa de preço', 'Quantas vendas · clique numa faixa para filtrar', `${Charts.legend([{ name: `≥ ${zs(MIN)} (seu mínimo)`, color: C1 }, { name: 'abaixo', color: C4 }])}<div id="ch-bandn"></div>`)}
        ${card('Zeny por faixa de preço', 'Onde o dinheiro realmente está · clique para filtrar', `${Charts.legend([{ name: `≥ ${zs(MIN)}`, color: C1 }, { name: 'abaixo', color: C4 }])}<div id="ch-bandz"></div>`)}
      </div>
      <div class="grid g2">
        ${card('Zeny por categoria', 'Todas as vendas detectadas no período · clique para filtrar', '<div id="ch-mcat"></div>')}
        ${card('Itens com mais zeny vendido', 'Vendas detectadas no período · clique para filtrar', '<div id="ch-mitem"></div>')}
      </div>
      ${card(`Vendas detectadas <span class="muted small">(${inP.length})</span>`, 'As mais recentes primeiro · clique para ver o item', tapeTable(inP.slice().sort((a, b) => b.at - a.at)), { cls: 'flush' })}`;
    // day chart: period range, all filters but the day
    const days = dayList(pool.length ? Math.min(...pool.map((t) => t.at)) : null);
    const dm = new Map(days.map((d) => [d, { hi: 0, lo: 0, n: 0 }]));
    for (const t of pool) if (bandOk(t)) { const g = dm.get(dayKey(t.at)); if (g) { g[t.unit >= MIN ? 'hi' : 'lo'] += t.unit * t.count; g.n++; } }
    const series = [{ name: `vendas ≥ ${zs(MIN)}`, color: C1 }, { name: `vendas < ${zs(MIN)}`, color: C4 }];
    Charts.columns($('#ch-mday'), days.map((d) => { const g = dm.get(d); return { key: d, label: dayLabel(d), parts: [g.hi, g.lo], tip: Charts.head(esc(dayLong(d))) + Charts.row(C1, zs(g.hi), series[0].name) + Charts.row(C4, zs(g.lo), series[1].name) + `<div class="tt-s">${g.n} vendas · total ${zs(g.hi + g.lo)}</div>` }; }),
      { series, onClick: (d) => setF('d', d.key), selKey: F.d, height: 240, empty: 'Sem vendas detectadas no período (a vigia guarda 14 dias).' });
    // bands: all filters but the band
    const inPb = pool.filter((t) => inPeriod(t.at));
    const B = BANDS().map((b, i) => { const xs = inPb.filter((t) => t.unit >= b.lo && t.unit < b.hi); return { ...b, i, n: xs.length, zz: zz(xs) }; });
    const totN = inPb.length || 1, totZ = zz(inPb) || 1;
    const bandCols = (key) => B.map((b) => ({ key: String(b.i), label: b.label, parts: b.lo >= MIN ? [b[key], 0] : [0, b[key]], tip: Charts.head(esc(b.label)) + Charts.row(b.lo >= MIN ? C1 : C4, key === 'n' ? b.n + ' vendas' : zs(b.zz), key === 'n' ? pct(b.n / totN, false) + ' das vendas' : pct(b.zz / totZ, false) + ' do zeny') }));
    const bser = [{ name: '≥ mínimo', color: C1 }, { name: 'abaixo', color: C4 }];
    Charts.columns($('#ch-bandn'), bandCols('n'), { series: bser, fmt: (x) => Charts.short(x), onClick: (d) => setF('band', d.key), selKey: F.band, labelEvery: 1, height: 200 });
    Charts.columns($('#ch-bandz'), bandCols('zz'), { series: bser, onClick: (d) => setF('band', d.key), selKey: F.band, labelEvery: 1, height: 200 });
    // categories: every category (all tape), all filters but category
    const cm = new Map();
    for (const t of T) if (inPeriod(t.at) && bandOk(t) && (!F.item || String(t.id) === F.item)) { const g = cm.get(t.cat) || { z: 0, n: 0 }; g.z += t.unit * t.count; g.n++; cm.set(t.cat, g); }
    Charts.hbars($('#ch-mcat'), [...cm].sort((a, b) => b[1].z - a[1].z).map(([k, g]) => ({ key: k, label: catName(k), values: [g.z], tip: Charts.head(esc(catName(k))) + Charts.row(null, zs(g.z) + ' zeny') + `<div class="tt-s">${g.n} vendas detectadas</div>` })),
      { onClick: (r) => setF('cat', r.key), selKey: F.cat, labelW: 110 });
    const im = new Map();
    for (const t of T) if (inPeriod(t.at) && bandOk(t) && (!F.cat || t.cat === F.cat)) { const g = im.get(t.id) || { nome: t.nome, z: 0, n: 0 }; g.z += t.unit * t.count; g.n++; im.set(t.id, g); }
    Charts.hbars($('#ch-mitem'), [...im].sort((a, b) => b[1].z - a[1].z).slice(0, 10).map(([k, g]) => ({ key: String(k), label: g.nome, values: [g.z], tip: Charts.head(esc(g.nome)) + Charts.row(null, zs(g.z) + ' zeny') + `<div class="tt-s">${g.n} vendas · média ${zs(g.z / g.n)}</div>` })),
      { onClick: (r) => setF('item', r.key), selKey: F.item });
  }
  function tapeTable(xs) {
    if (!xs.length) return '<div class="empty">Nenhuma venda detectada para este filtro.</div>';
    return `<div class="tw tall"><table><thead><tr><th>Quando</th><th>Item</th><th>Runas</th><th class="num">Preço un.</th><th class="num">Qtd</th></tr></thead><tbody>
      ${xs.slice(0, 150).map((t) => `<tr class="click" data-item="${t.id}"><td class="nowrap">${dt(t.at)}</td><td>${itemCell((t.refino ? '+' + t.refino + ' ' : '') + t.nome, byId.get(t.id)?.icone)}</td><td class="small muted" style="white-space:normal">${esc(t.runes.join(' · ') || (t.matched ? 'sem runas' : '—'))}</td><td class="num">${z(t.unit)}</td><td class="num">${t.count}</td></tr>`).join('')}
    </tbody></table></div>${xs.length > 150 ? `<p class="muted small" style="padding:0 18px">Mostrando 150 de ${xs.length}.</p>` : ''}`;
  }

  function mItens(v, nav) {
    const m = ui.market;
    const watch = S.settings.watch || {};
    const prev = S.deltas || {};
    let rows = S.items.filter((i) => i.moeda === 'ZENY').map((i) => ({ ...i,
      disc: i.media7DiasMinor && i.menorUnitarioMinor != null ? (i.menorUnitarioMinor - i.media7DiasMinor) / i.media7DiasMinor : null,
      delta: prev[i.key] != null && i.menorUnitarioMinor != null ? (i.menorUnitarioMinor - prev[i.key]) / (prev[i.key] || 1) : null,
      turnover: (i.vendas7Dias || 0) * (i.media7DiasMinor || 0), sellThrough: (i.vendas7Dias || 0) / ((i.vendas7Dias || 0) + (i.anuncios || 0) || 1) }));
    if (F.cat) rows = rows.filter((r) => r.categoria === F.cat);
    const forTop = rows.filter((r) => (!m.only || (r.media7DiasMinor || 0) >= MIN));
    if (m.q) { const q = m.q.toLowerCase(); rows = rows.filter((r) => String(r.nome).toLowerCase().includes(q) || String(r.itemId) === q); }
    if (F.item) rows = rows.filter((r) => String(r.itemId) === F.item);
    if (m.offers) rows = rows.filter((r) => r.anuncios > 0);
    if (m.fav) rows = rows.filter((r) => watch[r.itemId]);
    if (m.only) rows = rows.filter((r) => (r.media7DiasMinor || 0) >= MIN);
    if (m.deals) rows = rows.filter((r) => !GEAR.includes(r.categoria) && r.categoria !== 'visuais' && r.disc != null && r.disc <= -0.3 && (r.vendas7Dias || 0) > 0);
    const k = m.sort;
    rows.sort((a, b) => { const x = a[k], y = b[k]; if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1; return (typeof x === 'string' ? x.localeCompare(y) : x - y) * (m.asc ? 1 : -1); });
    const per = 100, pages = Math.max(1, Math.ceil(rows.length / per));
    m.page = Math.min(m.page, pages - 1);
    const shown = rows.slice(m.page * per, m.page * per + per);
    const th = (key, label, num = true, title = '') => `<th class="sort ${num ? 'num' : ''} ${m.sort === key ? 'sorted' + (m.asc ? ' asc' : '') : ''}" data-sort="${key}" ${title ? `title="${title}"` : ''} tabindex="0">${label}</th>`;
    const lastScan = S.scans.at(-1);
    const MET = { turnover: ['Zeny/7d', zs], vendas7Dias: ['Vendas/7d', (x) => String(Math.round(x))], sellThrough: ['Giro', (x) => Math.round(x * 100) + '%'] };
    v.innerHTML = `${viewHead('Mercado', 'Todos os itens do Mercado Central: preço, média de 7 dias, giro e movimento' + filtNote())}${nav}
      ${card(`Top 15 por ${MET[m.metric][0].toLowerCase()}`, `${m.only ? `Média de venda ≥ ${zs(MIN)} · ` : ''}${m.metric === 'sellThrough' ? 'só itens com 5+ vendas na semana · ' : ''}clique para filtrar`, '<div id="ch-top"></div>',
        { act: `<div class="seg" role="group" aria-label="Métrica">${Object.entries(MET).map(([k2, [l]]) => `<button data-metric="${k2}" class="${m.metric === k2 ? 'on' : ''}">${l}</button>`).join('')}</div>` })}
      <div class="card flush" style="margin-top:16px">
        <div class="card-h"><div><h3>Todos os itens <span class="muted small">(${rows.length.toLocaleString('pt-BR')})</span></h3><div class="hint">Último scan ${lastScan ? dt(lastScan.at) + ` (${lastScan.count} de ${lastScan.total ?? '?'})` : '–'} · Δ = mudança do menor preço desde o scan anterior · Giro = vendas ÷ (vendas + anúncios)</div></div></div>
        <div class="toolbar" style="padding:0 18px">
          <input type="search" id="mq" placeholder="Filtrar a tabela…" value="${esc(m.q)}" style="width:220px" aria-label="Filtrar a tabela">
          <label class="chk"><input type="checkbox" id="moff" ${m.offers ? 'checked' : ''}> com ofertas</label>
          <label class="chk"><input type="checkbox" id="mfav" ${m.fav ? 'checked' : ''}> só favoritos ★</label>
          <label class="chk"><input type="checkbox" id="monly" ${m.only ? 'checked' : ''}> só média ≥ ${zs(MIN)}</label>
          <label class="chk" title="menor preço ≥30% abaixo da média de 7 dias, com vendas na semana (fora equipamentos, cuja média mistura itens com runa)"><input type="checkbox" id="mdeal" ${m.deals ? 'checked' : ''}> pechinchas</label>
        </div>
        <div class="tw tall"><table><thead><tr><th></th>${th('nome', 'Item', false)}${th('categoria', 'Categoria', false)}${th('menorUnitarioMinor', 'Menor preço')}${th('media7DiasMinor', 'Média 7d')}${th('disc', 'vs média')}${th('delta', 'Δ scan')}${th('vendas7Dias', 'Vendas 7d')}${th('turnover', 'Zeny/7d')}${th('sellThrough', 'Giro')}${th('anuncios', 'Anúncios')}${th('variacaoPercentual', 'Variação')}</tr></thead><tbody>
          ${shown.map((r) => `<tr class="click ${String(r.itemId) === F.item ? 'hl' : ''}" data-item="${r.itemId}"><td><button class="star ${watch[r.itemId] ? 'on' : ''}" data-star="${r.itemId}" title="favoritar (entra no scan detalhado)" aria-label="favoritar">★</button></td>
            <td>${itemCell(r.nome, r.icone)}</td><td class="muted">${esc(catName(r.categoria))}</td><td class="num">${z(r.menorUnitarioMinor)}</td><td class="num">${z(r.media7DiasMinor)}</td>
            <td class="num ${r.disc < -0.05 ? 'up' : r.disc > 0.05 ? 'down' : ''}">${pct(r.disc)}</td><td class="num ${r.delta < 0 ? 'up' : r.delta > 0 ? 'down' : ''}">${pct(r.delta)}</td>
            <td class="num">${r.vendas7Dias ?? '–'}</td><td class="num">${r.turnover ? zs(r.turnover) : '–'}</td><td class="num">${r.vendas7Dias ? pct(r.sellThrough, false) : '–'}</td><td class="num">${r.anuncios ?? '–'}</td>
            <td class="num">${r.variacaoPercentual == null ? '–' : `<span class="${r.variacaoPercentual >= 0 ? 'up' : 'down'}">${r.variacaoPercentual > 0 ? '+' : ''}${r.variacaoPercentual}%</span>`}</td></tr>`).join('') || '<tr><td colspan="12" class="empty">Nada aqui. Rode um sync ou mude os filtros.</td></tr>'}
        </tbody></table></div>
        <div class="pager"><button class="btn ghost sm" id="pp" ${m.page ? '' : 'disabled'} aria-label="página anterior">‹</button> ${m.page + 1} / ${pages} <button class="btn ghost sm" id="pn" ${m.page < pages - 1 ? '' : 'disabled'} aria-label="próxima página">›</button></div>
      </div>`;
    const met = m.metric;
    const top = forTop.filter((r) => (r[met] || 0) > 0 && (met !== 'sellThrough' || (r.vendas7Dias || 0) >= 5)).sort((a, b) => b[met] - a[met]).slice(0, 15);
    Charts.hbars($('#ch-top'), top.map((r) => ({ key: String(r.itemId), label: r.nome, values: [r[met]],
      tip: Charts.head(esc(r.nome) + ` · ${esc(catName(r.categoria))}`) + Charts.row(null, MET[met][1](r[met]), MET[met][0]) + `<div class="tt-s">${r.vendas7Dias || 0} vendas/7d · média ${zs(r.media7DiasMinor)}<br>movimento ${zs(r.turnover)} · ${r.anuncios ?? 0} anúncios · giro ${pct(r.sellThrough, false)} · menor ${zs(r.menorUnitarioMinor)}</div>` })),
      { onClick: (r) => setF('item', r.key), selKey: F.item, fmt: MET[met][1], labelW: 200 });
    const re = () => { m.page = 0; rerender('mercado'); };
    let t; $('#mq').oninput = (e) => { clearTimeout(t); t = setTimeout(() => { m.q = e.target.value; re(); const n = $('#mq'); if (n) { n.focus(); n.setSelectionRange(m.q.length, m.q.length); } }, 250); };
    $('#moff').onchange = (e) => { m.offers = e.target.checked; re(); };
    $('#mfav').onchange = (e) => { m.fav = e.target.checked; re(); };
    $('#monly').onchange = (e) => { m.only = e.target.checked; re(); };
    $('#mdeal').onchange = (e) => { m.deals = e.target.checked; if (m.deals) { m.sort = 'disc'; m.asc = true; } re(); };
    v.querySelectorAll('[data-metric]').forEach((b) => (b.onclick = () => { m.metric = b.dataset.metric; rerender('mercado'); }));
    v.querySelectorAll('[data-sort]').forEach((h) => { const f = () => { if (m.sort === h.dataset.sort) m.asc = !m.asc; else { m.sort = h.dataset.sort; m.asc = h.dataset.sort === 'nome' || h.dataset.sort === 'categoria'; } rerender('mercado'); }; h.onclick = f; h.onkeydown = (e) => { if (e.key === 'Enter') f(); }; });
    $('#pp').onclick = () => { m.page--; rerender('mercado'); };
    $('#pn').onclick = () => { m.page++; rerender('mercado'); };
  }

  async function mRunas(v, nav) {
    const salesBySlot = {}; for (const t of I.tape) if (t.matched) salesBySlot[t.slot] = (salesBySlot[t.slot] || 0) + 1;
    const slots = [...I.slots].sort((a, b) => (salesBySlot[b.slot] || 0) - (salesBySlot[a.slot] || 0) || b.n - a.n);
    if (!slots.length) { v.innerHTML = viewHead('Mercado', '') + nav + '<div class="card empty">Ainda não há dados de runas. O próximo sync faz o estudo (leva uns 3 minutos a mais).</div>'; return; }
    const slot = slots.some((s) => s.slot === F.slot) ? F.slot : slots[0].slot;
    const m = slots.find((s) => s.slot === slot);
    const runeOk = (t) => !F.rune || t.runes.some((r) => normRune(r) === normRune(F.rune));
    const sales = I.tape.filter((t) => t.slot === slot && t.matched && inPeriod(t.at) && (!F.item || String(t.id) === F.item) && (F.band == null || bandOf(t.unit) === +F.band));
    const salesR = sales.filter(runeOk);
    v.innerHTML = `${viewHead('Mercado', 'Runas: quanto cada uma soma ao preço, o que realmente vende e quais itens disputam cada slot' + filtNote())}${nav}
      <div class="toolbar">
        <label class="small muted" for="slot-pick">Slot</label>
        <select id="slot-pick">${slots.map((s) => `<option value="${esc(s.slot)}" ${s.slot === slot ? 'selected' : ''}>${esc(s.slot)} (${salesBySlot[s.slot] || 0} vendas · ${s.n} anúncios)</option>`).join('')}</select>
        <span class="muted small">${m.n.toLocaleString('pt-BR')} anúncios estudados · ${m.items} itens · mediana ${zs(m.medianUnit)} · refino +1 ≈ ${pct(m.refPct)} · carta ≈ ${pct(m.cardPct)}${m.n < 300 ? ' · <span class="chip warn">⚠ poucos dados</span>' : ''}</span>
      </div>
      <div class="kpis" id="slot-kpis">${skel(70)}</div>
      <div class="grid g2">
        ${card('Quanto cada runa soma ao preço', 'Prêmio sobre o item sem runas · clique numa runa para filtrar', `${Charts.legend([{ name: 'valor típico', color: C1 }, { name: 'valor alto (top 10%)', color: C2 }])}<div id="ch-prem"></div>`)}
        ${card('Runas nas vendas', `Em quantas vendas ≥ ${zs(MIN)} e abaixo cada runa aparece · clique para filtrar`, `${Charts.legend([{ name: `vendas ≥ ${zs(MIN)}`, color: C1 }, { name: 'vendas abaixo', color: C4 }])}<div id="ch-ssold"></div>`)}
      </div>
      <div class="grid g3r">
        ${card('Preço de venda por nº de runas', `Mediana das vendas reais${F.rune ? ' com a runa filtrada' : ''}`, '<div id="ch-count"></div>')}
        ${card(`Vendas mais caras <span class="muted small">(${salesR.length})</span>`, 'Vendas detectadas com runas identificadas · clique para ver o item', bigSales(salesR), { cls: 'flush' })}
      </div>
      <div id="slot-report">${card('Ranking de runas neste slot', 'Carregando…', skel(200))}</div>`;
    $('#slot-pick').onchange = (e) => { const f = { ...F, slot: e.target.value, rune: null }; goHash(hashFor({ f })); };
    const st = [...m.stats].filter((s) => s.n >= 8).sort((a, b) => b.premP90 - a.premP90).slice(0, 12);
    Charts.hbars($('#ch-prem'), st.map((s) => ({ key: runeKey(s.stat), label: cap(s.stat), values: [s.premMed * 100, s.premP90 * 100],
      tip: Charts.head(esc(cap(s.stat))) + Charts.row(C1, pct(s.premMed), `valor típico ${s.medVal}`) + Charts.row(C2, pct(s.premP90), `valor alto ${Math.round(s.p90Val * 10) / 10}`) + `<div class="tt-s">${pct(s.perPointPct)} por ponto · ${s.n} anúncios com esta runa</div>` })),
      { colors: [C1, C2], fmt: (x) => '+' + Math.round(x) + '%', barH: 10, labelW: 160, onClick: (r) => setF('rune', r.key), selKey: F.rune });
    const cnt = new Map();
    for (const t of sales) for (const s2 of new Set(t.runes.map(normRune))) { const o = cnt.get(s2) || { hi: 0, lo: 0 }; o[t.unit >= MIN ? 'hi' : 'lo']++; cnt.set(s2, o); }
    const nHi = sales.filter((t) => t.unit >= MIN).length || 1, nLo = sales.filter((t) => t.unit < MIN).length || 1;
    const sr = [...cnt.entries()].map(([k, o]) => ({ k, hi: o.hi / nHi, lo: o.lo / nLo, o })).filter((x) => x.o.hi + x.o.lo >= 3).sort((a, b) => b.hi - a.hi).slice(0, 12);
    Charts.hbars($('#ch-ssold'), sr.map((x) => ({ key: x.k, label: cap(x.k), values: [x.hi * 100, x.lo * 100], tip: Charts.head(esc(cap(x.k))) + Charts.row(C1, Math.round(x.hi * 100) + '%', `das vendas ≥ ${zs(MIN)} (${x.o.hi})`) + Charts.row(C4, Math.round(x.lo * 100) + '%', `das vendas abaixo (${x.o.lo})`) })),
      { colors: [C1, C4], fmt: (x) => Math.round(x) + '%', barH: 10, labelW: 160, onClick: (r) => setF('rune', r.key), selKey: F.rune && normRune(F.rune), empty: 'Sem vendas com runas identificadas para este filtro.' });
    const byN = []; for (const t of salesR) { const k = Math.min(4, t.runes.length); (byN[k] = byN[k] || []).push(t.unit); }
    Charts.columns($('#ch-count'), [0, 1, 2, 3, 4].filter((k) => byN[k] && byN[k].length).map((k) => ({ key: String(k), label: k === 4 ? '4+' : String(k), v: median(byN[k]),
      tip: Charts.head(`${k === 4 ? '4 ou mais' : k} runa${k === 1 ? '' : 's'}`) + Charts.row(null, zs(median(byN[k])), 'mediana') + `<div class="tt-s">${byN[k].length} vendas · maior ${zs(Math.max(...byN[k]))}</div>` })),
      { labelEvery: 1, height: 200, empty: 'Sem vendas com runas para este filtro.' });
    // slot KPIs + the study tables (from /api/slot)
    let rep;
    try { rep = await cached('slot:' + slot, 60000, () => api('/api/slot?name=' + encodeURIComponent(slot))); } catch (e) { rep = null; }
    if (!isView('mercado/runas') || !$('#slot-report')) return;
    if (!rep) { $('#slot-report').innerHTML = '<div class="card empty">Não consegui ler o estudo deste slot.</div>'; $('#slot-kpis').innerHTML = ''; return; }
    const items = rep.items, model = rep.model || {};
    const sold7 = sum(items, (i) => i.vendas7d), listed = sum(items, (i) => i.anuncios);
    const tapeN = (S.tape || []).length, tapeM = (S.tape || []).filter((t) => t.matched).length;
    $('#slot-kpis').innerHTML = `
      ${tile('Itens no slot', items.length, `${items.filter((i) => i.vendas7d > 0).length} venderam na semana`)}
      ${tile('Vendas 7d / anúncios', `${sold7} / ${listed}`, `giro ${pct(sold7 / Math.max(1, sold7 + listed), false)} · estoque p/ ${sold7 ? (listed / (sold7 / 7)).toFixed(1).replace('.', ',') : '∞'} dias`)}
      ${tile('Refino', pct(m.refPct), 'por nível')}
      ${tile('Carta', pct(m.cardPct))}
      ${tile('Modelo de runas', m.r2 != null ? Math.round(m.r2 * 100) + '%' : '–', `explicado${model.sd ? ' · erro típico ×' + Math.exp(model.sd).toFixed(1) : ''}`)}`;
    const offer = (o) => (o ? `<b>${zs(o.unit)}</b> <span class="muted small">${esc(o.nome || '')}</span>` : '–');
    const itemsF = items.filter((i) => !F.item || String(i.itemId) === F.item);
    const salesT = rep.sales.filter((t) => inPeriod(t.at) && (!F.item || String(t.itemId) === F.item) && (!F.rune || (t.opcoes || []).some((o) => runeMatch(o, F.rune))));
    $('#slot-report').innerHTML = `
      ${card('Ranking de runas neste slot', `Ordenado por valor × procura. Estudo de ${rep.studyAt ? dt(rep.studyAt) : '–'} · vendas detectadas pela vigia: ${tapeN} (${tapeM} com runas) · clique numa runa para filtrar`, `<div class="tw tall"><table><thead><tr><th>#</th><th>Runa</th>
        <th class="num" title="anúncios no estudo com esta runa">À venda</th><th class="num" title="anúncios em que esta é a ÚNICA runa">Só ela</th><th class="num" title="preço mediano quando é a única runa, em múltiplos do item sem runa">Preço só com ela</th>
        <th class="num" title="prêmio do modelo no valor típico">Prêmio típico</th><th class="num">Valor alto (90%)</th><th class="num">Prêmio alto</th>
        <th class="num" title="parte do estoque com esta runa parada há mais de 3 dias: alto = pouca procura">Parado 3d+</th>
        <th class="num" title="vendas reais com esta runa">Vendas reais</th><th class="num" title="vendas ÷ (vendas + anúncios)">Giro</th><th class="num">Mais barato agora (típico+)</th></tr></thead><tbody>
        ${rep.stats.map((s, i) => `<tr class="click ${runeKey(s.stat) === F.rune ? 'hl' : ''}" data-fk="rune" data-fv="${esc(runeKey(s.stat))}" tabindex="0"><td class="muted">${i + 1}</td><td><b>${esc(cap(s.stat))}</b></td><td class="num">${s.offers}</td>
          <td class="num">${s.singleN || '–'}</td><td class="num">${s.singleMedRel ? '×' + s.singleMedRel.toFixed(1) : '–'}</td>
          <td class="num">${pct(s.premMed)} <span class="muted small">(${+s.medVal.toFixed(1)})</span></td><td class="num">${+s.p90Val.toFixed(1)}</td><td class="num"><b>${pct(s.premP90)}</b></td>
          <td class="num ${s.staleShare > 0.6 ? 'down' : s.staleShare < 0.3 ? 'up' : ''}">${s.staleShare == null ? '–' : pct(s.staleShare, false)}</td>
          <td class="num">${s.soldN ? Math.round(s.soldN) : '–'}</td><td class="num">${s.soldN >= 3 ? pct(s.sellThrough, false) : '–'}</td>
          <td class="num">${offer(s.cheapTypical)}</td></tr>`).join('')}
      </tbody></table></div>`, { cls: 'flush' })}
      <div class="grid g2" style="margin-top:16px">
        ${card('Mais runas valem mais?', 'Preço em múltiplos do item sem runa', `<div class="tw"><table><thead><tr><th>Runas na peça</th><th class="num">À venda</th><th class="num">Pedido (×base)</th><th class="num">Parado 3d+</th><th class="num">Vendas reais</th><th class="num">Vendido (×base)</th><th class="num">Giro</th></tr></thead><tbody>
          ${(rep.runeCount || []).map((g) => `<tr><td>${g.n === 0 ? 'sem runa' : g.n >= 4 ? '4 ou mais' : g.n}</td><td class="num">${g.asks}</td><td class="num">${g.medRel ? '×' + g.medRel.toFixed(1) : '–'}</td><td class="num">${g.staleShare == null ? '–' : pct(g.staleShare, false)}</td><td class="num">${g.sold ? Math.round(g.sold) : '–'}</td><td class="num">${g.soldMedRel ? '×' + g.soldMedRel.toFixed(1) : '–'}</td><td class="num">${g.sold >= 3 ? pct(g.sellThrough, false) : '–'}</td></tr>`).join('')}
        </tbody></table></div>`)}
        ${card('Onde focar', 'As runas que mais valorizam cada slot · clique num slot', `<div class="tw"><table><thead><tr><th>Slot</th><th>1ª</th><th>2ª</th><th>3ª</th></tr></thead><tbody>
          ${slots.map((s) => { const top = s.stats.filter((x) => x.n >= 8 && x.premP90 > 0).sort((a, b) => b.premP90 - a.premP90).slice(0, 3); return `<tr class="click ${s.slot === slot ? 'hl' : ''}" data-fk="slot" data-fv="${esc(s.slot)}" data-fset="1" tabindex="0"><td><b>${esc(s.slot)}</b></td>${[0, 1, 2].map((i) => `<td>${top[i] ? `${esc(cap(top[i].stat))} <span class="muted small">${pct(top[i].premP90)}</span>` : '–'}</td>`).join('')}</tr>`; }).join('')}
        </tbody></table></div>`)}
      </div>
      ${card(`Itens que disputam o slot <span class="muted small">(${itemsF.length})</span>`, 'Um comprador compara todos ao mesmo tempo · clique para ver o item', `<div class="tw tall"><table><thead><tr><th>Item</th><th class="num" title="valor estimado do item sem runas, pelo modelo">Base</th><th class="num">Menor pedido</th><th class="num">Média vendida 7d</th><th class="num">Última venda</th>
        <th class="num">Vendas 7d</th><th class="num">Anúncios</th><th class="num" title="vendas / (vendas + anúncios)">Giro</th><th class="num" title="anúncios ÷ vendas por dia">Estoque p/</th><th class="num">Detectadas</th></tr></thead><tbody>
        ${itemsF.map((i) => `<tr class="click" data-item="${i.itemId}"><td>${itemCell(i.nome, i.icone)}</td><td class="num">${zs(i.base)}</td><td class="num">${zs(i.min)}</td><td class="num">${zs(i.avg7)}</td>
          <td class="num">${i.last ? zs(i.last.unitarioMinor) + ` <span class="muted small">${ago(i.last.em)}</span>` : '–'}</td><td class="num">${i.vendas7d}</td><td class="num">${i.anuncios}</td>
          <td class="num ${i.sellThrough < 0.15 ? 'down' : i.sellThrough > 0.5 ? 'up' : ''}">${pct(i.sellThrough, false)}</td><td class="num">${i.daysOfStock == null ? (i.anuncios ? '∞' : '–') : i.daysOfStock.toFixed(1).replace('.', ',') + ' d'}</td><td class="num">${i.detected || '–'}</td></tr>`).join('')}
      </tbody></table></div>`, { cls: 'flush' })}
      ${card(`Vendas detectadas neste slot <span class="muted small">(${salesT.length})</span>`, 'Preço e quanto tempo ficou à venda', salesT.length ? `<div class="tw tall"><table><thead><tr><th>Quando</th><th>Item</th><th class="num">Preço</th><th class="num">Ficou à venda</th><th></th></tr></thead><tbody>
        ${salesT.slice(0, 120).map((t) => `<tr class="click" data-item="${t.itemId}"><td class="nowrap">${dt(t.at)}</td><td>${itemCell(t.nome, byId.get(t.itemId)?.icone, t.matched ? { refino: t.refino, opcoes: t.opcoes, cartas: t.cartas } : null)}</td><td class="num">${z(t.unit)}</td>
          <td class="num">${t.listedAt ? dur(t.at - t.listedAt) : '–'}</td><td class="small muted">${t.matched ? 'runas identificadas' : t.vanished ? `${t.vanished} anúncio(s) sumiram, nenhum no preço` : 'sem detalhe'}</td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">Nada para este filtro. Ligue a vigia (Config) e deixe o jogo aberto: cada venda aparece aqui com preço e runas.</div>', { cls: 'flush' })}`;
  }
  function bigSales(xs) {
    const big = [...xs].sort((a, b) => b.unit - a.unit).slice(0, 25);
    if (!big.length) return '<div class="empty">Sem vendas para este filtro.</div>';
    return `<div class="tw mid"><table><thead><tr><th>Item</th><th>Runas</th><th class="num">Preço</th><th class="num">Quando</th></tr></thead><tbody>${big.map((t) => `<tr class="click" data-item="${t.id}"><td>${itemCell((t.refino ? '+' + t.refino + ' ' : '') + t.nome, byId.get(t.id)?.icone)}</td><td class="small muted" style="white-space:normal">${t.runes.map((r) => (F.rune && normRune(r) === normRune(F.rune) ? `<b>${esc(r)}</b>` : esc(r))).join(' · ') || '—'}</td><td class="num">${z(t.unit)}</td><td class="num">${new Date(t.at).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}</td></tr>`).join('')}</tbody></table></div>`;
  }

  function mInfla(v, nav) {
    const X = I.index;
    if (!X) { v.innerHTML = `${viewHead('Mercado', '')}${nav}<div class="card empty">Reinicie o servidor do tracker para ver o índice.</div>`; return; }
    const G = [['all', 'Mercado todo', C1], ['gear', 'Equipamento', C2], ['stack', 'Consumíveis e materiais', C3]];
    const last = (g) => (X.series[g] || []).slice(-1)[0];
    const sign = (x) => (x == null ? '–' : (x > 0 ? '+' : '') + (Math.round(x * 1000) / 10).toLocaleString('pt-BR') + '%');
    const coin = X.coin || [], c7 = coin.length > 1 ? coin[coin.length - 1].price / (coin.find((x) => x.day >= new Date(Date.parse(coin[coin.length - 1].day) - 7 * DAY).toISOString().slice(0, 10)) || coin[0]).price - 1 : null;
    const w = X.week.all;
    const note = w == null ? 'Ainda poucos dias para medir.'
      : w > 0.02 ? `Inflação: os mesmos itens ficaram ${sign(w)} mais caros em 7 dias. Zeny parado perde valor; vale manter mais capital em itens que sobem ou girando em trades.`
      : w < -0.02 ? `Deflação: os mesmos itens ficaram ${sign(-w).replace('+', '')} mais baratos em 7 dias. Seu zeny compra mais a cada dia; itens parados é que perdem valor, então guarde em zeny e venda equipamento cedo.`
      : 'Estável: preços dos mesmos itens mudaram menos de 2% em 7 dias.';
    const kcol = (x) => (x == null ? '' : x > 0.02 ? 'down' : x < -0.02 ? 'up' : '');
    v.innerHTML = `${viewHead('Mercado', 'Quanto custam os MESMOS itens de um dia para o outro: o valor do seu zeny')}${nav}
      <div class="kpis">
        ${G.map(([g, l]) => tile(`${l} (7 dias)`, `<span class="${kcol(X.week[g])}">${sign(X.week[g])}</span>`, last(g) ? `índice ${last(g).idx.toFixed(1).replace('.', ',')} · ontem ${sign(X.day[g])}` : 'sem dados')).join('')}
        ${tile('Moeda de MVP (7 dias)', `<span class="${kcol(c7)}">${sign(c7)}</span>`, coin.length ? `último ${zs(coin[coin.length - 1].price)}` : 'sem dados')}
      </div>
      ${card('Índice de preços em zeny', '100 = primeiro dia com dados suficientes. Acima de 100 = seu zeny compra menos (inflação); abaixo = compra mais · clique num dia para filtrar',
        `${Charts.legend([...G.map(([, l, c]) => ({ name: l, color: c, line: true })), { name: '100 = início', color: 'var(--muted)', line: true }])}<div id="ch-idx"></div><div class="note">${esc(note)}</div>`)}
      <div class="grid g2" style="margin-top:16px">
        ${card('Moeda de MVP', 'Preço médio por dia: o item mais usado como “reserva de valor”', '<div id="ch-coin"></div>')}
        ${card('Dia a dia', 'Variação diária de cada índice e quantos itens entraram na conta (n). Dias com poucos itens (*) repetem o valor anterior.', '<div id="itbl"></div>', { cls: 'flush' })}
      </div>`;
    const toT = (d) => new Date(d + 'T12:00:00').getTime();
    const selT = F.d ? toT(F.d) : null;
    Charts.lines($('#ch-idx'), G.map(([g, l, c]) => ({ name: l, color: c, pts: (X.series[g] || []).map((p) => ({ t: toT(p.day), v: p.idx, sub: `n ${p.n}${p.thin ? '*' : ''}` })) })),
      { zero: false, ref: 100, yFmt: (x) => x.toFixed(0), height: 280, onClick: (t) => setF('d', dayKey(t)), selT, aria: 'Índice de preços por dia', empty: 'Ainda poucos dias com dados: volte amanhã.' });
    Charts.lines($('#ch-coin'), [{ name: 'Moeda de MVP', color: C4, pts: coin.map((p) => ({ t: toT(p.day), v: p.price, sub: `${p.n} vendas` })) }],
      { zero: false, height: 220, onClick: (t) => setF('d', dayKey(t)), selT, aria: 'Preço da Moeda de MVP por dia' });
    const days = [...new Set(G.flatMap(([g]) => (X.series[g] || []).map((p) => p.day)))].sort().reverse();
    const cell = (g, d) => { const p = (X.series[g] || []).find((q) => q.day === d); if (!p) return '<td class="num">–</td><td class="num">–</td>'; return `<td class="num ${p.dayPct > 0.02 ? 'down' : p.dayPct < -0.02 ? 'up' : ''}">${p.thin ? '*' : sign(p.dayPct)}</td><td class="num muted">${p.n}</td>`; };
    $('#itbl').innerHTML = `<div class="tw mid"><table><thead><tr><th>Dia</th>${G.map(([, l]) => `<th class="num">${l}</th><th class="num">n</th>`).join('')}</tr></thead><tbody>${days.map((d) => `<tr class="click ${F.d === d ? 'hl' : ''}" data-fk="d" data-fv="${d}" tabindex="0"><td>${dayLabel(d)}</td>${G.map(([g]) => cell(g, d)).join('')}</tr>`).join('')}</tbody></table></div>`;
  }

  /* ---------- AI brief ---------- */
  const r0 = (x) => (x == null || !isFinite(x) ? null : Math.round(x));
  const runesTxt = (o) => (o || []).map((x) => x.texto).join(', ');
  async function buildDigest() {
    const RS = await cached('runes', 5 * 60000, () => api('/api/runes'));
    const opps = await cached('opps', 5 * 60000, () => api('/api/opportunities'));
    const now = Date.now();
    const sales = salesRows();
    const active = S.listings.filter((l) => l.status === 'ATIVA').map(analyzeListing);
    const in7 = sales.filter((x) => now - x.at < 7 * DAY), in30 = sales.filter((x) => now - x.at < 30 * DAY);
    const slots = Object.values(RS.models).sort((a, b) => b.n - a.n);
    const slotMarket = {};
    for (const it of S.items) {
      if (it.moeda !== 'ZENY' || !GEAR.includes(it.categoria)) continue;
      const sl = /^Equipamento \((.*)\)$/.exec(it.tipo || '');
      const key = sl ? (sl[1] === 'Cabeça' ? 'Cabeça (Topo)' : sl[1]) : /^acess/i.test((it.tipo || '').normalize('NFD').replace(/[̀-ͯ]/g, '')) ? 'Acessório' : it.tipo;
      const g = (slotMarket[key] ||= { items: 0, sold7d: 0, listings: 0, top: [] });
      g.items++; g.sold7d += it.vendas7Dias || 0; g.listings += it.anuncios || 0;
      if (it.vendas7Dias) g.top.push({ item: it.nome, sold7d: it.vendas7Dias, listings: it.anuncios, avgSale7d: r0(it.media7DiasMinor) });
    }
    return {
      generatedAt: new Date(now).toISOString(),
      settings: { patienceDays: patience(), targetChance: targetP(), priceSensitivityK: S.sim?.k || 2.5, kIsAssumed: !!S.sim?.assumed, feePct: 5 },
      mySales: { net7d: r0(sum(in7, (x) => x.net)), count7d: in7.length, net30d: r0(sum(in30, (x) => x.net)), count30d: in30.length,
        medianHoursToSell: r0(median(sales.map((x) => x.tts).filter((x) => x != null)) / 36e5),
        recent: sales.slice(0, 15).map((x) => ({ item: x.nome, runes: runesTxt(x.l?.opcoes) || undefined, refine: x.l?.refino || undefined, gross: r0(x.gross), net: r0(x.net), hoursToSell: x.tts != null ? r0(x.tts / 36e5) : null, at: new Date(x.at).toISOString().slice(0, 16) })) },
      myActiveListings: active.map((a) => {
        const s = suggest(a), f = s?.inp.fm;
        return { item: a.L.nome, refine: a.L.refino || 0, runes: runesTxt(a.L.opcoes) || undefined, cards: cardsText(a.L.cartas) || undefined, qty: a.L.quantidade, myUnitPrice: r0(a.myUnit),
          listedHoursAgo: r0(a.age / 36e5), fair: r0(s?.inp.F), fairBasis: f ? (f.bySubstitute ? 'capped by same-slot substitute ' + f.bySubstitute.nome : f.bySales ? 'capped by real sales' : 'rune model, confidence ' + f.confidence) : '7-day avg sale',
          cheapestCompetitor: r0(s?.inp.S), similarListings: a.similarCount, item7dSales: a.vendas7d, item7dAvgSale: r0(a.avg7), itemListings: a.row?.anuncios,
          suggested: r0(s?.price), chanceAtMyPrice: s ? +s.now.P.toFixed(2) : null, chanceAtSuggested: s ? +s.at.P.toFixed(2) : null, slow: !!s?.floored };
      }),
      slots: slots.map((m) => ({ slot: m.slot, modelListings: m.n, modelR2: m.r2 != null ? +m.r2.toFixed(2) : null, weakData: m.n < 300, refinePctPerLevel: +(m.refPct * 100).toFixed(0),
        topRunes: m.stats.filter((x) => x.n >= 8).slice(0, 5).map((x) => ({ rune: x.stat, typicalValue: +x.medVal.toFixed(1), premiumTypicalPct: r0(x.premMed * 100), highValue: +x.p90Val.toFixed(1), premiumHighPct: r0(x.premP90 * 100) })),
        market: slotMarket[m.slot] ? { items: slotMarket[m.slot].items, sold7d: slotMarket[m.slot].sold7d, listings: slotMarket[m.slot].listings,
          sellThrough: +(slotMarket[m.slot].sold7d / Math.max(1, slotMarket[m.slot].sold7d + slotMarket[m.slot].listings)).toFixed(2),
          topSellers: slotMarket[m.slot].top.sort((x, y) => y.sold7d - x.sold7d).slice(0, 5) } : null })),
      detectedSales: { total: (S.tape || []).length, withRunes: (S.tape || []).filter((t) => t.matched).length,
        recent: (S.tape || []).slice(0, 30).map((t) => ({ item: t.nome, unit: t.unit, runes: runesTxt(t.opcoes) || undefined, refine: t.refino || undefined, at: new Date(t.at).toISOString().slice(0, 16) })) },
      resaleOpportunities: opps.slice(0, 15).map((o) => ({ item: o.nome, runes: runesTxt(o.opcoes), refine: o.refino || 0, ask: r0(o.unit), fair: r0(o.fair), profitAfterFee: r0(o.profit), sellThrough: +o.sellThrough.toFixed(2), sold7d: o.vendas7d, confidence: o.confidence })),
    };
  }
  function md(src) {
    const inline = (t) => esc(t).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*]+)\*/g, '$1<i>$2</i>');
    const lines = String(src || '').replace(/\r/g, '').split('\n');
    let html = '', list = null, para = [];
    const flushP = () => { if (para.length) { html += `<p>${inline(para.join(' '))}</p>`; para = []; } };
    const flushL = () => { if (list) { html += `</${list}>`; list = null; } };
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      if (/^\s*\|.*\|\s*$/.test(ln) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] || '')) {
        flushP(); flushL();
        const cells = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
        html += '<div class="tw"><table><thead><tr>' + cells(ln).map((c) => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>';
        i += 2;
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { html += '<tr>' + cells(lines[i]).map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>'; i++; }
        html += '</tbody></table></div>'; i--; continue;
      }
      let m;
      if ((m = /^(#{1,4})\s+(.*)$/.exec(ln))) { flushP(); flushL(); const n = Math.min(4, m[1].length + 1); html += `<h${n}>${inline(m[2])}</h${n}>`; continue; }
      if ((m = /^\s*[-*]\s+(.*)$/.exec(ln))) { flushP(); if (list !== 'ul') { flushL(); html += '<ul>'; list = 'ul'; } html += `<li>${inline(m[1])}</li>`; continue; }
      if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(ln))) { flushP(); if (list !== 'ol') { flushL(); html += '<ol>'; list = 'ol'; } html += `<li>${inline(m[1])}</li>`; continue; }
      if (!ln.trim()) { flushP(); flushL(); continue; }
      if (/^\s*(---|\*\*\*)\s*$/.test(ln)) { flushP(); flushL(); html += '<hr>'; continue; }
      flushL(); para.push(ln.trim());
    }
    flushP(); flushL();
    return html;
  }
  async function mIA(v, nav) {
    const b = ui.brief;
    if (!v.querySelector('#br-go')) v.innerHTML = `${viewHead('Mercado', '')}${nav}${skel(300)}`;
    const list = await cached('briefs', 30000, () => api('/api/briefs')).catch(() => []);
    if (!b.text && list[0] && !b.busy) { const r = await api('/api/brief/' + list[0].id).catch(() => null); if (r) { b.id = r.id; b.text = r.text; } }
    if (!isView('mercado/ia')) return;
    v.innerHTML = `${viewHead('Mercado', 'Análise de estratégia: o Claude lê um resumo dos seus dados e propõe um plano')}${nav}
      <div class="card">
        <p class="muted small" style="margin-top:0">O painel resume seus anúncios, preços sugeridos, slots, vendas detectadas e oportunidades, e pede ao Claude (pelo Claude Code instalado neste PC, sem chave de API) um plano de ação. O Claude só recebe esse resumo e não tem ferramentas: não mexe em nada. Leva 1 a 3 minutos.</p>
        <div class="toolbar">
          <input id="br-focus" type="text" class="grow" placeholder="Pergunta opcional (ex: vale a pena farmar runas de Conjuração para acessórios?)" value="${esc(b.focus || '')}" aria-label="Pergunta">
          <select id="br-lang" aria-label="Idioma"><option value="pt" ${b.lang !== 'en' ? 'selected' : ''}>Português</option><option value="en" ${b.lang === 'en' ? 'selected' : ''}>English</option></select>
          <button class="btn primary" id="br-go" ${b.busy ? 'disabled' : ''}>${b.busy ? 'Gerando…' : 'Gerar análise'}</button>
          <button class="btn ghost" id="br-data" title="ver exatamente o que é enviado">ver dados</button>
        </div>
        ${b.error ? `<div class="note" style="border:1px solid var(--bad)"><b>Não deu certo.</b> ${b.auth ? 'O Claude Code deste PC não está logado (a sessão expirou). Abra um terminal, rode <code>claude</code>, digite <code>/login</code> e entre na sua conta; depois clique em Gerar de novo.' : ''}<pre class="small" style="white-space:pre-wrap">${esc(b.error)}</pre></div>` : ''}
        <pre id="br-digest" class="code" hidden style="max-height:300px"></pre>
      </div>
      <div class="grid g3" style="margin-top:16px">
        <div class="card brief">${b.busy ? '<div class="empty">O Claude está analisando seus dados…</div>' : b.text ? md(b.text) : '<div class="empty">Nenhuma análise ainda. Clique em Gerar análise.</div>'}</div>
        ${card('Análises anteriores', '', list.length ? list.map((x) => `<div style="padding:4px 0"><a href="#" data-brief="${esc(x.id)}" ${x.id === b.id ? 'style="font-weight:650"' : ''}>${dt(x.at)}</a>${x.focus ? ` <span class="muted small">· ${esc(x.focus.slice(0, 40))}</span>` : ''}</div>`).join('') : '<div class="muted small">–</div>')}
      </div>`;
    $('#br-go').onclick = async () => {
      b.focus = $('#br-focus').value.trim(); b.lang = $('#br-lang').value; b.busy = true; b.error = null; b.auth = false;
      mIA($('#main'), nav);
      try {
        const digest = await buildDigest();
        const r = await api('/api/brief', { digest, focus: b.focus, lang: b.lang });
        if (r.ok) { b.id = r.id; b.text = r.text; drop('briefs'); } else { b.error = r.error; b.auth = !!r.auth; }
      } catch (e) { b.error = e.message; }
      b.busy = false;
      if (isView('mercado/ia')) render();
    };
    $('#br-data').onclick = async () => { const el = $('#br-digest'); if (el.hidden) el.textContent = JSON.stringify(await buildDigest(), null, 1); el.hidden = !el.hidden; };
    v.querySelectorAll('[data-brief]').forEach((a) => (a.onclick = async (e) => { e.preventDefault(); const r = await api('/api/brief/' + a.dataset.brief); b.id = r.id; b.text = r.text; b.error = null; render(); }));
  }

  /* ================= CONFIG ================= */
  async function renderConfig() {
    const v = $('#main');
    const s = S.settings;
    const link = R.gameLink();
    v.innerHTML = `${viewHead('Config', 'Ligação com o jogo, sincronização e dados')}
      <div class="grid g2">
        ${card('Como sincronizar', '', `<ol style="margin:0;padding-left:20px;line-height:1.7">
          <li>Mostre a barra de favoritos (Ctrl+Shift+B) e <b>arraste este botão para ela</b>: &nbsp; <a class="btn primary sm" id="bm" href="#">◆ RCI Sync</a>
            <div class="small muted">O botão só carrega o código atual do painel, então ele se atualiza sozinho.</div></li>
          <li>Abra o jogo, entre no personagem e abra o <b>Mercado Central</b> uma vez.</li>
          <li>Clique em <b>RCI Sync</b> na barra de favoritos. Este painel abre numa aba e recebe os dados. Na primeira vez, permita pop-ups para o site do jogo.</li>
        </ol>
        <p class="muted small">O sync lê o mercado inteiro (${Math.ceil((S.scans.at(-1)?.total || 2000) / (s.perPage || 100))} páginas), seus anúncios, o histórico do Mercado e os detalhes de até ${s.deepLimit} itens. Ele usa a sessão que o jogo já tem aberta e não guarda seu login.</p>
        <details><summary class="muted small" style="cursor:pointer">Alternativa sem favorito: colar no Console (F12)</summary>
          <p class="small muted">Abra o Console na aba do jogo, cole o código e aperte Enter.</p>
          <button class="btn" id="copy-code">Copiar código</button> <span id="copied" class="muted small"></span></details>`)}
        ${card('Ligação com o jogo', link ? 'Esta aba é o relay: recebe os dados do jogo e executa os comandos.' : 'Esta aba não está ligada ao jogo.', `
          <div class="statrow"><span><span class="dot ${link ? 'good' : R.active() ? 'warn' : ''}" style="display:inline-block;margin-right:6px"></span><b>${link ? 'ligado' : R.active() ? 'aberto pelo sync, mas a aba do jogo fechou' : 'sem ligação'}</b></span>${R.title() ? `<span>${esc(R.title())}</span>` : ''}</div>
          ${R.lines().length ? `<pre class="code" style="max-height:220px">${esc(R.lines().slice(-40).join('\n'))}</pre>` : '<p class="muted small">Sem mensagens do jogo nesta aba. Para ligar, clique no RCI Sync na aba do jogo: ele abre (ou reaproveita) a aba do painel.</p>'}`)}
      </div>
      ${card('Configurações do sync', '', `<div class="form">
        <label for="s-delay">Intervalo entre chamadas (ms)</label><input type="number" min="150" step="50" id="s-delay" value="${s.delayMs}"><span>Mais alto = mais gentil com o servidor.</span>
        <label for="s-per">Itens por página no scan</label><input type="number" min="36" max="200" step="1" id="s-per" value="${s.perPage}"><span>Se o servidor recusar, o sync volta para 36.</span>
        <label for="s-deep">Máx. itens no scan detalhado</label><input type="number" min="0" max="500" id="s-deep" value="${s.deepLimit}"><span>Livro de ofertas + histórico de 30 dias por item.</span>
        <label for="s-sold">Detalhar itens que já vendi</label><input type="checkbox" class="chk" id="s-sold" ${s.deepSold ? 'checked' : ''}><span></span>
        <label for="s-runes">Estudo de runas</label><input type="checkbox" class="chk" id="s-runes" ${s.runeStudy ? 'checked' : ''}><span>Lê todos os anúncios com runa de todos os equipamentos (≈3 min). Alimenta Runas e o laboratório.</span>
        <label for="s-runeh">Intervalo do estudo (horas)</label><input type="number" min="1" max="168" id="s-runeh" value="${s.runeStudyHours ?? 20}"><span>Só roda se o último estudo tiver mais que isso.</span>
        <label for="s-watch">Vigia de vendas (minutos)</label><input type="number" min="0" max="240" id="s-watch" value="${s.watchMin ?? 60}"><span>Depois do sync, continua relendo o mercado a cada N minutos e registra cada venda com preço e runas. 0 = desligada. Precisa da aba do jogo e desta aba abertas.</span>
        <label for="s-mail">Ler o Correio também</label><input type="checkbox" class="chk" id="s-mail" ${s.scanMail ? 'checked' : ''}><span>Opcional: o histórico do Mercado já traz as vendas.</span>
      </div><p><button class="btn primary" id="s-save">Salvar</button> <span id="s-ok" class="muted small"></span></p>`)}
      ${card('Dados', `Tudo fica em <code>market-tracker/data/</code> no seu PC · <a href="/api/export">baixar backup (JSON)</a>`, S.syncs.length ? `<div class="tw mid"><table><thead><tr><th>Sync</th><th class="num">Mercado</th><th class="num">Anúncios</th><th class="num">Eventos</th><th class="num">Detalhes</th><th class="num">Correio</th></tr></thead><tbody>
        ${S.syncs.slice().reverse().map((x) => `<tr><td>${dt(x.at)}</td><td class="num">${x.market ?? '–'}</td><td class="num">${x.listings ?? '–'}</td><td class="num">${x.events ?? '–'}</td><td class="num">${x.details ?? '–'}</td><td class="num">${x.mails ?? '–'}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">Nenhum sync ainda.</div>', { cls: '' })}
      <p class="muted small" style="margin-top:16px">Versão anterior do painel: <a href="/legacy/">/legacy/</a></p>`;
    $('#bm').onclick = (e) => { e.preventDefault(); alert('Arraste este botão para a barra de favoritos e use-o na aba do jogo.'); };
    $('#copy-code').onclick = async () => { const code = await (await fetch('/sync.js')).text(); await navigator.clipboard.writeText(code); $('#copied').textContent = 'copiado ✓'; };
    $('#s-save').onclick = async () => {
      const r = await api('/api/settings', { delayMs: +$('#s-delay').value, perPage: +$('#s-per').value, deepLimit: +$('#s-deep').value, deepSold: $('#s-sold').checked, scanMail: $('#s-mail').checked, runeStudy: $('#s-runes').checked, runeStudyHours: +$('#s-runeh').value || 20, watchMin: Math.max(0, +$('#s-watch').value || 0) });
      S.settings = r.settings; S.plan = r.plan; $('#s-ok').textContent = 'salvo ✓'; toast('Configurações salvas ✓');
    };
    try { const bm = await (await fetch('/bookmarklet')).text(); const a = $('#bm'); if (a) a.href = bm; } catch (e) {}
  }

  /* ================= DRAWERS ================= */
  let drawerKind = null;
  function openDrawer(kind, headHtml, bodyHtml) {
    drawerKind = kind;
    const h = $('#drawer-h');
    h.innerHTML = headHtml;
    let act = h.querySelector(':scope > .act');
    if (!act) { act = document.createElement('div'); act.className = 'act'; h.appendChild(act); }
    act.insertAdjacentHTML('beforeend', '<button class="iconbtn" id="drawer-x" aria-label="Fechar">✕</button>');
    $('#drawer-body').innerHTML = bodyHtml;
    const d = $('#drawer');
    if (d.hidden) { d.hidden = false; lastFocus = document.activeElement; }
    $('#drawer-x').onclick = closeDrawer;
    $('.drawer-panel').scrollTop = 0;
    setTimeout(() => $('#drawer-x')?.focus(), 30);
  }
  let lastFocus = null;
  function closeDrawer() {
    if ($('#drawer').hidden) return;
    $('#drawer').hidden = true; drawerKind = null; Charts.hideTip();
    if (route.i) goHash(hashFor({ i: null }));
    try { lastFocus && lastFocus.focus && lastFocus.focus(); } catch (e) {}
  }
  function openItem(id) {
    if (!id) return;
    if (route.i === String(id) && !$('#drawer').hidden) return;
    goHash(hashFor({ i: String(id) }));
  }
  async function showItem(id) {
    const row0 = byId.get(Number(id)) || {};
    openDrawer('item', `${icon(row0.icone)}<div><h2 id="drawer-title">${esc(row0.nome || '#' + id)}</h2><div class="muted small">carregando…</div></div>`, skel(400));
    let d;
    try { d = await api('/api/item/' + id); } catch (e) { $('#drawer-body').innerHTML = `<div class="empty">Não consegui carregar o item: ${esc(e.message)}</div>`; return; }
    if (route.i !== String(id)) return;
    const row = d.items.find((i) => i.moeda === 'ZENY') || d.items[0] || row0;
    const mine = S.listings.filter((l) => String(l.itemId) === String(id) && l.status === 'ATIVA');
    const det = d.details.sort((a, b) => a.refino - b.refino)[0];
    const watch = S.settings.watch || {};
    const hist = Object.entries(d.history || {}).map(([dia, h]) => ({ t: new Date(dia + 'T12:00:00').getTime(), ...h })).sort((a, b) => a.t - b.t);
    const ser = Object.values(d.series || {})[0] || [];
    const myUnits = new Set(mine.map((l) => Math.round(l.precoMinor / (l.quantidade || 1))));
    const tape = (S.tape || []).filter((t) => String(t.itemId) === String(id)).sort((a, b) => b.at - a.at);
    const mySales = salesRows().filter((s) => String(s.itemId) === String(id));
    const trades = (S.trades || []).filter((t) => String(t.itemId) === String(id));
    const runeAgg = new Map();
    for (const t of tape) if (t.matched) for (const k of new Set((t.opcoes || []).map((o) => normRune(o.texto || o)))) { const g = runeAgg.get(k) || []; g.push(t.unit); runeAgg.set(k, g); }
    const askAgg = new Map();
    for (const a of det?.anuncios || []) for (const k of new Set((a.opcoes || []).map((o) => normRune(o.texto || o)))) { const g = askAgg.get(k) || []; g.push(unitOf(a)); askAgg.set(k, g); }
    const slotName = (I?.tape || []).find((t) => String(t.id) === String(id))?.slot || null;
    const tt = row.tipo || '';
    openDrawer('item', `${icon(row.icone)}<div style="min-width:0"><h2 id="drawer-title">${esc(row.nome || '#' + id)}</h2><div class="muted small">#${id} · ${esc(catName(row.categoria))} · ${esc(tt)}</div></div>
      <div class="act"><button class="star ${watch[id] ? 'on' : ''}" data-star="${id}" title="favoritar (entra no scan detalhado)" aria-label="favoritar">★</button>
      <button class="btn sm ${F.item === String(id) ? '' : 'primary'}" id="it-filter">${F.item === String(id) ? 'Remover filtro' : 'Filtrar o app por este item'}</button></div>`,
      `<div class="kpis">
        ${tile('Menor preço', z(row.menorUnitarioMinor))}
        ${tile('Média 7d', z(row.media7DiasMinor), row.variacaoPercentual != null ? `variação ${row.variacaoPercentual > 0 ? '+' : ''}${row.variacaoPercentual}%` : '')}
        ${tile('Último negócio', z(det?.ficha?.ultimoPrecoMinor ?? row.ultimaVenda?.unitarioMinor), dt(det?.ficha?.ultimaNegociacaoEm ?? row.ultimaVenda?.em))}
        ${tile('Em estoque', z(det?.resumo?.emEstoque ?? det?.ficha?.emEstoque), `${row.anuncios ?? '–'} anúncios${det?.resumo?.especiais ? ` · ${det.resumo.especiais} com runa/carta` : ''}`)}
        ${tile('Vendas 7d', row.vendas7Dias ?? '–', `${det?.resumo?.totalDeNegociacoes ?? row.negociacoes ?? '–'} negócios no total`)}
      </div>
      ${mine.length || trades.length || mySales.length ? `<div class="note" style="margin:0 0 16px">${mine.length ? `<b>Seus anúncios:</b> ${mine.map((l) => `${z(l.precoMinor / (l.quantidade || 1))}/un${l.quantidade > 1 ? ' x' + l.quantidade : ''}${l.refino ? ' +' + l.refino : ''}${optText(l.opcoes) ? ' (' + esc(optText(l.opcoes)) + ')' : ''}`).join(' · ')} · <a href="${hashFor({ view: 'vender', f: { ...F, item: String(id) }, i: null })}">abrir em Vender →</a><br>` : ''}${mySales.length ? `<b>Você vendeu:</b> ${mySales.length}× · ${z(sum(mySales, (s) => s.net))} líquido<br>` : ''}${trades.length ? `<b>Laboratório:</b> ${trades.length} posição(ões) · lucro realizado ${z(sum(trades.filter((t) => t.status === 'vendido'), (t) => t.profit))}` : ''}</div>` : ''}
      ${card('Comparar por runas', 'Vendas e anúncios do mesmo item, filtrados pelas runas · confira se o preço tem base', '<div id="it-cmp"></div>', { id: 'it-cmp-card' })}
      ${card('Preço por dia (sem runas)', 'Média do dia; faixa = mínimo a máximo · dados do jogo, 30 dias acumulando a cada sync', '<div id="ch-hist"></div>')}
      <div class="grid g2" style="margin-top:16px">
        ${card('Menor anúncio a cada sync', '', '<div id="ch-ser"></div>')}
        ${card('Runas nas vendas deste item', runeAgg.size ? `Preço mediano das vendas com cada runa${slotName ? ' · clique para ver no estudo de runas' : ''}` : 'Pedidos atuais por runa (ainda sem vendas com runas identificadas)', '<div id="ch-irunes"></div>')}
      </div>
      ${card(`Vendas recentes <span class="muted small">(${tape.length + mySales.length})</span>`, 'Detectadas pela vigia e as suas', tape.length || mySales.length ? `<div class="tw mid"><table><thead><tr><th>Quando</th><th>Quem</th><th>Runas / refino</th><th class="num">Preço un.</th><th class="num">Ficou à venda</th></tr></thead><tbody>
        ${[...mySales.map((s) => ({ at: s.at, who: '<span class="chip acc">você</span>', runes: (s.l?.refino ? '+' + s.l.refino + ' ' : '') + optText(s.l?.opcoes), unit: s.unit, tts: s.tts })),
           ...tape.map((t) => ({ at: t.at, who: '<span class="muted small">mercado</span>', runes: t.matched ? (t.refino ? '+' + t.refino + ' ' : '') + optText(t.opcoes) : '', unit: t.unit, tts: t.listedAt ? t.at - t.listedAt : null, count: t.count }))]
          .sort((a, b) => b.at - a.at).slice(0, 60).map((x) => `<tr><td class="nowrap">${dt(x.at)}</td><td>${x.who}</td><td class="small muted" style="white-space:normal">${esc(x.runes || '—')}</td><td class="num">${z(x.unit)}${x.count > 1 ? ` <span class="muted small">x${x.count}</span>` : ''}</td><td class="num">${dur(x.tts)}</td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">Nenhuma venda detectada deste item ainda.</div>', { cls: 'flush' })}
      ${trades.length ? card('Seus trades deste item', 'Laboratório e piloto automático', `<div class="tw"><table><thead><tr><th>Runas</th><th class="num">Comprado</th><th class="num">Alvo</th><th>Situação</th><th class="num">Lucro</th><th class="num">Aberta</th></tr></thead><tbody>
        ${trades.map((t) => `<tr><td class="small">${esc(optText(t.opcoes) || 'sem runas')}${t.auto ? ' <span class="chip acc">piloto</span>' : ''}</td><td class="num">${z(t.buyPrice)}</td><td class="num">${z(t.targetPrice)}</td><td><span class="chip ${t.status === 'vendido' ? 'good' : t.status === 'falhou' ? 'bad' : 'warn'}">${esc(t.status)}</span></td><td class="num ${t.profit > 0 ? 'up' : t.profit < 0 ? 'down' : ''}">${t.status === 'vendido' ? z(t.profit) : '–'}</td><td class="num">${new Date(t.openedAt).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}</td></tr>`).join('')}
      </tbody></table></div>`, { cls: 'flush' }) : ''}
      ${det?.variacoes?.length ? card('Sem runas, por refino', '', `<div class="tw"><table><thead><tr><th>Refino</th><th class="num">Preço base</th><th class="num">Média 7d</th><th class="num">Estoque</th><th class="num">Anúncios</th><th class="num">Negócios</th><th class="num">Variação</th></tr></thead><tbody>
        ${det.variacoes.map((x) => `<tr><td>+${x.refino}</td><td class="num">${z(x.precoBaseMinor)}</td><td class="num">${z(x.media7DiasMinor)}</td><td class="num">${z(x.estoque)}</td><td class="num">${x.anuncios ?? '–'}</td><td class="num">${x.negociacoes ?? '–'}</td><td class="num">${x.variacaoPercentual == null ? '–' : x.variacaoPercentual + '%'}</td></tr>`).join('')}</tbody></table></div>`, { cls: 'flush' }) : ''}
      <div class="grid g2" style="margin-top:16px">
        ${card(`Livro de ofertas${det && det.refino ? ' +' + det.refino : ''}`, 'Vendedores por preço', det?.vendedores?.length ? `<div class="tw mid"><table><thead><tr><th class="num">Preço un.</th><th class="num">Quantidade</th><th></th></tr></thead><tbody>${det.vendedores.map((x) => `<tr><td class="num">${z(x.precoUnitarioMinor)}</td><td class="num">${z(x.quantidade)}</td><td>${myUnits.has(Math.round(x.precoUnitarioMinor)) ? '<span class="chip good">seu preço</span>' : ''}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">Sem detalhes ainda. Favorite (★) e rode o sync.</div>', { cls: 'flush' })}
        ${card(`Anúncios <span class="muted small">(${det?.anuncios?.length || 0})</span>`, `Atualizado ${det ? dt(det.at) : '–'}`, det?.anuncios?.length ? `<div class="tw mid"><table><thead><tr><th class="num">Un.</th><th class="num">Qtd</th><th>Refino / cartas / runas</th><th class="num">Desde</th><th></th></tr></thead><tbody>
          ${[...det.anuncios].sort((a, b) => unitOf(a) - unitOf(b)).map((a) => `<tr><td class="num">${z(unitOf(a))}</td><td class="num">${a.qtd}</td><td class="small">${a.refino ? '+' + a.refino : ''} ${esc(cardsText(a.cartas))} ${esc(optText(a.opcoes))}</td><td class="num">${dur(Date.now() - a.criadaEm)}</td><td>${a.minha ? '<span class="chip good">seu</span>' : ''}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">–</div>', { cls: 'flush' })}
      </div>`);
    renderCmp(d.comps || { sales: [], asks: [] }, id);
    $('#it-filter').onclick = () => { const f = { ...F, item: F.item === String(id) ? null : String(id) }; $('#drawer').hidden = true; drawerKind = null; goHash(hashFor({ f, i: null })); };
    Charts.lines($('#ch-hist'), [{ name: 'média do dia', color: C1, pts: hist.map((h) => ({ t: h.t, v: h.media, sub: `mín ${z(h.min)} · máx ${z(h.max)} · ${h.unidades} un. em ${h.vendas} vendas` })) }],
      { band: { color: C1, pts: hist.map((h) => ({ t: h.t, lo: h.min, hi: h.max })) }, height: 220, aria: 'Preço médio por dia', empty: 'Sem histórico ainda. Favorite (★) e rode o sync.' });
    Charts.lines($('#ch-ser'), [{ name: 'menor anúncio', color: C3, pts: ser.map((p) => ({ t: p.at, v: p.min, sub: `média 7d ${z(p.avg7)} · ${p.anuncios ?? '–'} anúncios` })) }],
      { height: 200, xFmt: (t) => new Date(t).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }), aria: 'Menor anúncio a cada sync',
        tipFor: (t, ps) => Charts.head(esc(dt(t))) + (ps[0] ? Charts.row(C3, z(ps[0].v), 'menor anúncio') + `<div class="tt-s">${ps[0].sub}</div>` : '') });
    const agg = runeAgg.size ? runeAgg : askAgg;
    const rows = [...agg].map(([k, xs]) => ({ k, med: median(xs), n: xs.length })).filter((x) => x.k).sort((a, b) => b.med - a.med).slice(0, 10);
    Charts.hbars($('#ch-irunes'), rows.map((x) => ({ key: x.k, label: cap(x.k), values: [x.med], tip: Charts.head(esc(cap(x.k))) + Charts.row(null, z(x.med), runeAgg.size ? 'mediana vendida' : 'mediana pedida') + `<div class="tt-s">${x.n} ${runeAgg.size ? 'venda(s)' : 'anúncio(s)'}</div>` })),
      { labelW: 140, empty: 'Sem runas registradas para este item.', onClick: slotName ? (r) => { $('#drawer').hidden = true; drawerKind = null; goHash(hashFor({ view: 'mercado', sub: 'runas', f: { ...F, slot: slotName, rune: r.key, item: String(id) }, i: null })); } : null });
  }

  /* ---- rune comparison inside the item panel ----
     Reference = the runes of the row you clicked (scanner offer, listing, position); without one, pick runes by hand.
     "Iguais ou melhores" + "só essas runas" is exactly the evidence the fair value uses. */
  const runeVal = (o) => { const m = String((o && (o.texto || o.nome)) || o || '').match(/(\d+(?:[.,]\d+)?)/); return m ? Number(m[1].replace(',', '.')) : 1; };
  const runeMapC = (opcoes) => { const m = {}; for (const o of opcoes || []) { const t = normRune(o); if (t) m[t] = Math.max(m[t] || 0, runeVal(o)); } return m; };
  const CMP_MODES = [['ge', 'Iguais ou melhores'], ['same', 'Mesmas runas, qualquer valor'], ['any', 'Pelo menos uma'], ['all', 'Tudo']];
  function renderCmp(comps, id) {
    const box = $('#it-cmp'); if (!box) return;
    const ref = ui.itemRef && ui.itemRef.itemId === String(id) ? ui.itemRef : null;
    const rv = ref ? runeMapC(ref.opcoes) : {};
    const rows = [...comps.sales.map((x) => ({ ...x, kind: 'venda' })), ...comps.asks.map((x) => ({ ...x, kind: 'anúncio' }))].map((x) => ({ ...x, rm: runeMapC(x.opcoes) }));
    if (!ui.cmp || ui.cmp.id !== String(id)) ui.cmp = { id: String(id), mode: ref ? 'ge' : 'all', sel: Object.keys(rv), exact: !!ref, ref: !!ref, sort: 'at' };
    const c = ui.cmp;
    // rune types seen on this item, the reference's first
    const cnt = new Map(); for (const x of rows) for (const t of Object.keys(x.rm)) cnt.set(t, (cnt.get(t) || 0) + 1);
    const types = [...new Set([...Object.keys(rv), ...[...cnt].sort((a, b) => b[1] - a[1]).map(([t]) => t)])].slice(0, 16);
    const sel = new Set(c.sel);
    const useVals = !!(c.ref && ref);
    const minRef = useVals ? ref.refino || 0 : 0;
    const match = (x) => {
      if (c.mode === 'all' || !sel.size) return true;
      const has = [...sel].filter((t) => x.rm[t] != null);
      if (c.mode === 'any') return has.length > 0;
      if (has.length < sel.size) return false;
      if (c.exact && Object.keys(x.rm).some((t) => !sel.has(t))) return false;
      if (c.mode === 'ge') { if ((x.refino || 0) < minRef) return false; if (useVals && [...sel].some((t) => rv[t] != null && x.rm[t] < rv[t])) return false; }
      return true;
    };
    const M = rows.filter(match);
    const ms = M.filter((x) => x.kind === 'venda').map((x) => x.unit).sort((a, b) => a - b), ma = M.filter((x) => x.kind === 'anúncio').map((x) => x.unit).sort((a, b) => a - b);
    const q = (a, p) => (a.length ? a[Math.floor((a.length - 1) * p)] : null);
    const med = median(ms);
    const ratio = ref && ref.unit && med ? ref.unit / med : null;
    const order = { venda: 0, 'anúncio': 1 };
    const sorted = [...M].sort((a, b) => (c.sort === 'price' ? a.unit - b.unit : c.sort === 'kind' ? order[a.kind] - order[b.kind] || a.unit - b.unit : (b.at || 0) - (a.at || 0)));
    const filtering = sel.size && c.mode !== 'all';
    const runeChips = (x) => (x.opcoes || []).map((o) => {
      const t = normRune(o), inSel = sel.has(t), lower = useVals && rv[t] != null && x.rm[t] < rv[t];
      const cls = !filtering ? '' : inSel ? (lower ? 'lo' : 'ok') : 'ex';
      return `<span class="rchip ${cls}" title="${cls === 'lo' ? 'mais fraca que a referência' : cls === 'ok' ? 'igual ou melhor' : cls === 'ex' ? 'runa a mais' : ''}">${esc(String(o.texto || o).replace(/\s*variável/i, ''))}</span>`;
    }).join('') || '<span class="muted small">sem runas</span>';
    // strip plot: every matching sale and ask on a log price axis, with the reference price
    const pts = M.filter((x) => x.unit > 0);
    let strip = '';
    if (pts.length) {
      const vals = pts.map((x) => x.unit).concat(ref?.unit ? [ref.unit] : []);
      const lo = Math.min(...vals) * 0.85, hi = Math.max(...vals) * 1.15, W = 640, H = 64;
      const X = (v) => 12 + (W - 24) * (hi > lo ? Math.log(v / lo) / Math.log(hi / lo) : 0.5);
      const ticks = [1e4, 3e4, 1e5, 3e5, 1e6, 3e6, 1e7, 3e7, 1e8].filter((t) => t >= lo && t <= hi);
      strip = `<svg viewBox="0 0 ${W} ${H}" class="cmp-strip" role="img" aria-label="Preços comparáveis">
        ${ticks.map((t) => `<line x1="${X(t)}" x2="${X(t)}" y1="6" y2="${H - 18}" stroke="var(--grid)"/><text x="${X(t)}" y="${H - 4}" text-anchor="middle" font-size="10" fill="var(--muted)">${zs(t)}</text>`).join('')}
        ${pts.map((x) => `<circle cx="${X(x.unit)}" cy="${x.kind === 'venda' ? 20 : 36}" r="5" fill="${x.kind === 'venda' ? C1 : 'var(--surface)'}" stroke="${x.kind === 'venda' ? 'var(--surface)' : C3}" stroke-width="2"><title>${x.kind} ${z(x.unit)} · ${esc(optText(x.opcoes))}${x.refino ? ' · +' + x.refino : ''}</title></circle>`).join('')}
        ${ref?.unit ? `<line x1="${X(ref.unit)}" x2="${X(ref.unit)}" y1="10" y2="${H - 18}" stroke="var(--accent)" stroke-width="2"/><text x="${Math.min(W - 40, Math.max(40, X(ref.unit)))}" y="9" text-anchor="middle" font-size="10" font-weight="700" fill="var(--accent)">referência</text>` : ''}
      </svg><div class="small muted" style="margin:-2px 0 8px">${Charts.legend([{ name: 'vendas', color: C1 }, { name: 'anúncios agora', color: C3 }].concat(ref?.unit ? [{ name: 'preço da referência', color: 'var(--accent)' }] : []))}</div>`;
    }
    box.innerHTML = `
      ${ref ? `<div class="note" style="margin:0 0 10px">Referência: <b>${ref.refino ? '+' + ref.refino + ' ' : ''}${esc(optText(ref.opcoes))}</b>${ref.unit ? ` a <b>${z(ref.unit)}</b>` : ''} <label class="small" style="margin-left:8px"><input type="checkbox" id="cmp-ref" ${c.ref ? 'checked' : ''}> exigir valores iguais ou melhores</label></div>` : '<div class="small muted" style="margin-bottom:8px">Escolha as runas para comparar. Para usar as runas de uma oferta ou anúncio, abra o item clicando na linha dele.</div>'}
      <div class="toolbar" style="flex-wrap:wrap;gap:8px;margin:0 0 8px">
        <div class="seg">${CMP_MODES.map(([k, l]) => `<button data-cmode="${k}" class="${c.mode === k ? 'on' : ''}">${l}</button>`).join('')}</div>
        <label class="small muted"><input type="checkbox" id="cmp-exact" ${c.exact ? 'checked' : ''} ${c.mode === 'any' || c.mode === 'all' ? 'disabled' : ''}> só essas runas (sem extras)</label>
      </div>
      <div class="rpick">${types.map((t) => `<button class="rchip ${sel.has(t) ? 'on' : ''}" data-crune="${esc(t)}" aria-pressed="${sel.has(t)}">${esc(cap(t))}${rv[t] != null ? ` <b>${rv[t]}</b>` : ''} <span class="muted">${cnt.get(t) || 0}</span></button>`).join('') || '<span class="muted small">Nenhuma runa registrada neste item.</span>'}</div>
      <div class="kpis" style="margin:10px 0">
        ${tile('Vendas comparáveis', String(ms.length), ms.length ? `${zs(ms[0])} a ${zs(ms.at(-1))}` : 'nenhuma')}
        ${tile('Mediana vendida', z(med), ms.length >= 2 ? `quartil inferior ${zs(q(ms, 0.25))}` : ms.length ? 'só 1 venda' : '')}
        ${tile('Anúncio igual mais barato', z(ma[0]), `${ma.length} à venda agora`)}
        ${ref?.unit ? tile('Referência ÷ mediana', ratio ? ratio.toFixed(2) + '×' : '–', ratio ? (ratio < 0.7 ? 'bem abaixo do que vende' : ratio > 1.2 ? 'acima do que vende' : 'perto do que vende') : 'sem vendas para comparar') : ''}
      </div>
      ${strip}
      ${sorted.length ? `<div class="tw mid"><table><thead><tr>
        <th><button class="th-sort ${c.sort === 'kind' ? 'on' : ''}" data-csort="kind">Tipo</button></th><th>Runas</th><th class="num">Refino</th>
        <th class="num"><button class="th-sort ${c.sort === 'price' ? 'on' : ''}" data-csort="price">Preço un.</button></th>${ref?.unit ? '<th class="num">vs ref.</th>' : ''}
        <th class="num"><button class="th-sort ${c.sort === 'at' ? 'on' : ''}" data-csort="at">Quando</button></th><th>Fonte</th></tr></thead><tbody>
        ${sorted.slice(0, 150).map((x) => `<tr><td><span class="chip ${x.kind === 'venda' ? 'good' : ''}">${x.kind}</span></td><td style="white-space:normal">${runeChips(x)}</td><td class="num">${x.refino ? '+' + x.refino : ''}</td>
          <td class="num"><b>${z(x.unit)}</b></td>${ref?.unit ? `<td class="num ${x.unit >= ref.unit ? 'up' : 'down'}">${pct(x.unit / ref.unit - 1)}</td>` : ''}<td class="num nowrap">${x.at ? dt(x.at) : '–'}</td><td class="small muted">${esc(x.src || '')}</td></tr>`).join('')}
      </tbody></table></div>` : `<div class="empty">Nenhuma venda ou anúncio com essas runas.${c.mode === 'ge' ? ' Tente "Mesmas runas, qualquer valor" ou desmarque "só essas runas".' : ''}</div>`}
      <p class="small muted" style="margin:8px 0 0">Vendas: vigia do mercado, anúncios que sumiram (provável venda, últimos 30 dias) e as suas. "Sumiu (provável)" pode ter sido retirado sem vender. Runas: <span class="rchip ok">igual ou melhor</span> <span class="rchip lo">mais fraca</span> <span class="rchip ex">a mais</span></p>`;
    const re = () => renderCmp(comps, id);
    box.querySelectorAll('[data-cmode]').forEach((b) => (b.onclick = () => { c.mode = b.dataset.cmode; re(); }));
    box.querySelectorAll('[data-crune]').forEach((b) => (b.onclick = () => { const t = b.dataset.crune; c.sel = sel.has(t) ? c.sel.filter((x) => x !== t) : [...c.sel, t]; if (c.mode === 'all') c.mode = 'same'; re(); }));
    box.querySelectorAll('[data-csort]').forEach((b) => (b.onclick = () => { c.sort = b.dataset.csort; re(); }));
    const ex = $('#cmp-exact'); if (ex) ex.onchange = () => { c.exact = ex.checked; re(); };
    const rf = $('#cmp-ref'); if (rf) rf.onchange = () => { c.ref = rf.checked; re(); };
  }

  /* ================= PILOTO (autopilot control center) =================
     Everything the autopilot does, buying and selling, steered by a few knobs instead of by hand. Changes save as you
     move them and apply from the next cycle; the preview shows what the selling strategy would do to each listing. */
  const SELL_PRESETS = [
    { k: 'rapido', label: 'Rápido', sub: 'vende em ~2 dias', v: { sellStart: 0.85, sellDrop: 0.12, maxStep: 0.3 } },
    { k: 'equilibrado', label: 'Equilibrado', sub: '~4 dias', v: { sellStart: 0.95, sellDrop: 0.07, maxStep: 0.25 } },
    { k: 'preco', label: 'Melhor preço', sub: 'paciente', v: { sellStart: 1.05, sellDrop: 0.04, maxStep: 0.15 } },
  ];
  const presetOf = (c) => (SELL_PRESETS.find((p) => Object.entries(p.v).every(([k, v]) => Math.abs((c[k] ?? 0) - v) < 1e-6)) || {}).k || 'custom';
  let pilotSave = null, pilotPrev = null;
  /* ---------------- Avaliar: price estimator for any item + refine + runes ---------------- */
  const AV = (() => { try { return { id: null, refino: 0, runes: [], ...JSON.parse(localStorage.rciAvaliar || '{}') }; } catch { return { id: null, refino: 0, runes: [] }; } })();
  const avSave = () => { try { localStorage.rciAvaliar = JSON.stringify({ id: AV.id, refino: AV.refino, runes: AV.runes }); } catch {} };
  const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const zfull = (v) => (v == null ? '–' : Math.round(v).toLocaleString('pt-BR'));
  let avOpts = { id: null, v: null }, avT = null, avSeq = 0;
  async function avRuneOpts(id) {
    if (avOpts.id === id && avOpts.v) return avOpts.v;
    const v = await api('/api/estimate/runes?itemId=' + id).catch(() => ({ stats: [] }));
    avOpts = { id, v }; return v;
  }
  const runeText = (o, v) => `${o.label} ${o.neg ? '-' : '+'}${v}${o.pct ? '%' : ''}`;
  async function renderAvaliar() {
    const v = $('#main');
    const it = AV.id ? byId.get(Number(AV.id)) : null;
    const opts = it ? await avRuneOpts(it.itemId) : { stats: [] };
    if (!isView('avaliar')) return;
    const byStat = new Map(opts.stats.map((o) => [o.stat, o]));
    const runeRow = (r, i) => {
      const o = byStat.get(r.stat);
      return `<div class="av-rune" data-i="${i}">
        <select class="av-stat" aria-label="Runa ${i + 1}">${opts.stats.map((s) => `<option value="${esc(s.stat)}" ${s.stat === r.stat ? 'selected' : ''}>${esc(s.label)}${s.pct ? ' %' : ''}</option>`).join('')}</select>
        <input class="av-val" type="number" min="1" max="999" step="1" value="${esc(r.v)}" aria-label="Valor da runa ${i + 1}">
        <button class="iconbtn sm av-del" title="tirar esta runa" aria-label="Tirar runa">×</button>
        ${o ? `<small class="muted">comum ${o.med ?? '–'} · máx. visto ${o.max ?? '–'} · em ${o.n} anúncios</small>` : ''}
      </div>`;
    };
    v.innerHTML = viewHead('Avaliar item', 'Escolha o item, o refino e as runas: o preço sai do mesmo modelo que o piloto usa') + `
      <div class="av-grid">
        ${card('Item', 'Nome ou ID do item', `
          <div class="av-search">
            <input id="av-q" type="search" autocomplete="off" placeholder="ex.: Claymore, 1163…" value="${it ? esc(it.nome) : ''}">
            <div id="av-res" class="av-res" hidden></div>
          </div>
          ${it ? `<div class="av-pick">${icon(it.icone)}<div><b>${esc(it.nome)}</b><div class="muted small">#${it.itemId} · ${esc(it.tipo || it.categoria || '')}</div></div></div>` : '<div class="empty small">Busque um item para começar.</div>'}
          ${it ? `
          <label class="nk" style="margin-top:12px"><span>Refino</span>
            <select id="av-ref">${Array.from({ length: 11 }, (_, n) => `<option value="${n}" ${n === Number(AV.refino) ? 'selected' : ''}>${n ? '+' + n : 'sem refino'}</option>`).join('')}</select></label>
          <div class="av-runes-h"><b>Runas</b><span class="muted small">${opts.stats.length ? `${opts.stats.length} tipos aparecem neste slot` : 'sem dados de runas para este slot'}</span></div>
          <div id="av-runes">${AV.runes.map(runeRow).join('')}</div>
          ${opts.stats.length && AV.runes.length < 4 ? '<button class="btn sm" id="av-add">+ adicionar runa</button>' : ''}` : ''}
        `)}
        <div id="av-out">${it ? skel(360) : `<div class="card av-hero av-empty"><div class="av-frame"><span>?</span></div><div class="muted">O preço estimado aparece aqui.</div></div>`}</div>
      </div>`;
    // search
    const q = $('#av-q'), res = $('#av-res');
    const items = [...byId.values()].filter((x) => x.moeda === 'ZENY');
    const show = () => {
      const s = q.value.trim(), f = fold(s);
      if (!s) { res.hidden = true; return; }
      const hits = (/^\d+$/.test(s) ? items.filter((x) => String(x.itemId).startsWith(s)) : items.filter((x) => fold(x.nome).includes(f)))
        .sort((a, b) => (fold(a.nome).startsWith(f) ? 0 : 1) - (fold(b.nome).startsWith(f) ? 0 : 1) || (b.vendas7Dias || 0) - (a.vendas7Dias || 0)).slice(0, 10);
      res.innerHTML = hits.length ? hits.map((x) => `<button class="av-hit" data-id="${x.itemId}">${icon(x.icone)}<span><b>${esc(x.nome)}</b><small>#${x.itemId} · ${esc(x.tipo || x.categoria || '')}${x.vendas7Dias ? ` · ${x.vendas7Dias} vendas/7d` : ''}</small></span></button>`).join('') : '<div class="muted small" style="padding:8px">Nenhum item encontrado.</div>';
      res.hidden = false;
    };
    q.oninput = show; q.onfocus = () => { if (it && q.value === it.nome) q.select(); };
    q.onkeydown = (e) => { if (e.key === 'Enter') { const b = res.querySelector('.av-hit'); if (b) b.click(); } else if (e.key === 'Escape') res.hidden = true; };
    res.onclick = async (e) => {
      const b = e.target.closest('.av-hit'); if (!b) return;
      AV.id = Number(b.dataset.id); AV.refino = 0; AV.runes = [];
      const o = await avRuneOpts(AV.id);
      if (o.stats[0]) AV.runes = [{ stat: o.stats[0].stat, v: o.stats[0].med || 1 }];
      avSave(); renderAvaliar();
    };
    document.addEventListener('click', (e) => { if (!e.target.closest('.av-search')) res.hidden = true; }, { once: true });
    if (!it) return;
    // refine + runes
    $('#av-ref').onchange = (e) => { AV.refino = Number(e.target.value); avSave(); avEstimate(); };
    const rb = $('#av-runes');
    rb.onchange = rb.oninput = (e) => {
      const row = e.target.closest('.av-rune'); if (!row) return;
      const i = Number(row.dataset.i), r = AV.runes[i];
      if (e.target.classList.contains('av-stat')) { r.stat = e.target.value; const o = byStat.get(r.stat); if (e.type === 'change') { r.v = o?.med || 1; avSave(); renderAvaliar(); return; } }
      if (e.target.classList.contains('av-val')) r.v = Math.max(1, Math.min(999, Number(e.target.value) || 1));
      avSave(); avEstimate();
    };
    rb.onclick = (e) => { const b = e.target.closest('.av-del'); if (!b) return; AV.runes.splice(Number(b.closest('.av-rune').dataset.i), 1); avSave(); renderAvaliar(); };
    const add = $('#av-add');
    if (add) add.onclick = () => { const used = new Set(AV.runes.map((r) => r.stat)); const o = opts.stats.find((s) => !used.has(s.stat)) || opts.stats[0]; AV.runes.push({ stat: o.stat, v: o.med || 1 }); avSave(); renderAvaliar(); };
    avEstimate(0);
  }
  function avEstimate(delay = 250) {
    clearTimeout(avT);
    avT = setTimeout(async () => {
      const it = byId.get(Number(AV.id)); if (!it) return;
      const opts = avOpts.v || { stats: [] }, byStat = new Map(opts.stats.map((o) => [o.stat, o]));
      const opcoes = AV.runes.map((r) => byStat.get(r.stat) && { texto: runeText(byStat.get(r.stat), r.v) }).filter(Boolean);
      const seq = ++avSeq;
      const r = await api('/api/estimate', { itemId: it.itemId, refino: AV.refino, opcoes }).catch((e) => ({ error: e.message }));
      if (seq !== avSeq || !isView('avaliar')) return;
      const out = $('#av-out'); if (!out) return;
      if (r.error) { out.innerHTML = `<div class="card"><div class="empty">Não consegui avaliar: ${esc(r.error)}</div></div>`; return; }
      const confCls = { alta: 'good', 'média': 'warn', baixa: 'bad' }[r.confidence] || '';
      const lo = r.low ?? r.value * 0.7, hi = r.high ?? r.value * 1.3, span = Math.max(1, Math.log(hi) - Math.log(lo));
      const mk = Math.min(100, Math.max(0, ((Math.log(r.value) - Math.log(lo)) / span) * 100));
      const rar = (x) => ['r0', 'r1', 'r2', 'r3'][x?.raridade ?? 1] || 'r1';
      out.innerHTML = `
        <div class="card av-hero">
          <div class="av-frame${r.refino >= 7 ? ' glow' : ''}"><img src="${esc(r.item.icone)}" alt="${esc(r.item.nome)}" referrerpolicy="no-referrer">${r.refino ? `<em>+${r.refino}</em>` : ''}</div>
          <div class="av-head">
            <div class="av-name">${r.refino ? `<span class="av-ref">+${r.refino}</span> ` : ''}${esc(r.item.nome)}</div>
            <div class="av-chips">${r.opcoes.length ? r.opcoes.map((o) => `<span class="rchip">${esc(o.texto)}</span>`).join('') : '<span class="muted small">sem runas</span>'}</div>
            <div class="av-price"><small>Preço estimado</small><b>${zfull(r.value)}</b><span>zeny</span></div>
            <div class="av-range" title="faixa provável"><i style="left:${mk}%"></i></div>
            <div class="av-range-l"><span>${zs(lo)}</span><span class="chip ${confCls}">confiança ${esc(r.confidence)}</span><span>${zs(hi)}</span></div>
            <div class="muted small" style="margin-top:6px">${esc(r.how)}${r.evidence ? ` · ${r.evidence.sales} venda(s) e ${r.evidence.asks} anúncio(s) comparáveis` : ''}</div>
            ${r.note ? `<div class="note" style="margin:8px 0 0">⚠ ${esc(r.note)}</div>` : ''}
          </div>
        </div>
        ${r.rarity ? `<div class="card av-rare ${r.rarity.applied ? 'on' : ''}">
          <div class="av-rare-h"><span class="av-gem" aria-hidden="true">◆</span><div><b>${r.rarity.applied ? `Fator raridade ×${r.rarity.mult.toFixed(2).replace('.', ',')}` : 'Rolagem rara'}</b>
            <div class="muted small">${r.rarity.applied ? `subiu de ${zs(r.rarity.from)} para ${zs(r.value)}: ninguém vendeu este item com runas assim, então o modelo comum subestima. É um palpite: anuncie alto e deixe o piloto baixar devagar.` : 'já há vendas deste item com runas iguais ou melhores, então o preço segue essas vendas.'}</div></div></div>
          ${r.rarity.runes.map((x) => `<div class="av-rare-row"><span class="chip ${x.tier === 'único' ? 'bad' : 'warn'}">${esc(x.tier)}</span>
            <span><b>${esc(x.stat)} ${x.value}</b> <span class="muted small">· comum ${x.typical} · top 1% a partir de ${x.top1} · maior visto ${x.max} · ${x.atLeast ? `${x.atLeast} de ${x.seen} cópias do slot com ${x.value}+` : `nenhuma das ${x.seen} cópias do slot chega a ${x.value}`}</span></span>
            ${x.examples.length ? `<span class="small">${x.examples.map((e) => `<span class="rchip" title="${e.sale ? 'venda' : 'anúncio'}">${esc(x.stat)} ${e.v} · ${zs(e.u)}${e.sale ? ' ✓' : ''}</span>`).join('')}</span>` : ''}</div>`).join('')}
        </div>` : ''}
        <div class="ph-kpis" style="margin:12px 0">
          ${tile('Venda rápida', zs(r.prices.rapido), 'preço do piloto (~2 dias)')}
          ${tile('Equilibrado', zs(r.prices.equilibrado), '95% do valor')}
          ${tile('Você recebe', zs(r.prices.liquido), 'na venda rápida, após a taxa de 5%')}
          ${tile('NPC paga', r.npc != null ? zs(r.npc) : '–', r.npc != null ? 'por unidade' : 'abra o NPC 1x para aprender')}
          ${tile('Mercado do item', zs(r.item.menor), `${r.item.anuncios} anúncios · ${r.item.vendas7} vendas/7d`)}
        </div>
        ${r.parts.length ? card('O que pesa no preço', 'efeito de cada runa no modelo do slot', `<div class="av-parts">${r.parts.map((p) => `<div><span>${esc(p.stat)} ${esc(p.value)}</span><i><b class="${p.pct < 0 ? 'neg' : ''}" style="width:${Math.min(100, Math.abs(p.pct) * 100)}%"></b></i><em class="${p.pct < 0 ? 'neg' : 'pos'}">${p.pct >= 0 ? '+' : ''}${Math.round(p.pct * 100)}%</em></div>`).join('')}</div>`) : ''}
        ${card('Cópias parecidas', 'vendas e anúncios reais deste item, as mais parecidas primeiro', r.comps.length ? `<div class="tw"><table class="tbl"><thead><tr><th></th><th>Runas</th><th class="num">Preço</th><th class="num">Parecido</th><th>Quando</th></tr></thead><tbody>
          ${r.comps.map((c) => `<tr><td><span class="chip ${c.kind === 'venda' ? 'good' : ''}">${c.kind}</span></td><td>${c.refino ? `<b>+${c.refino}</b> ` : ''}${c.opcoes.map((o) => `<span class="rchip ${rar(o)}">${esc(o.texto)}</span>`).join(' ') || '<span class="muted">—</span>'}${c.better ? ' <span class="chip good" title="tem todas as suas runas, iguais ou mais fortes">≥ igual</span>' : ''}</td><td class="num">${zs(c.unit)}</td><td class="num">${c.cover}%</td><td class="muted small">${c.at ? ago(c.at) : '–'}</td></tr>`).join('')}
          </tbody></table></div>` : '<div class="empty small">Nenhuma venda ou anúncio parecido nos últimos 30 dias.</div>')}`;
    }, delay);
  }

  async function renderPiloto() {
    const v = $('#main');
    v.innerHTML = viewHead('Piloto automático', 'Compra, anuncia e reprecifica sozinho. Você só ajusta a estratégia', '') + skel(420);
    const [r, pv] = await Promise.all([api('/api/auto').catch(() => null), api('/api/auto/preview').catch(() => null)]);
    if (!isView('piloto')) return;
    if (!r) { v.innerHTML = viewHead('Piloto automático', '') + '<div class="empty">Sem resposta do servidor.</div>'; return; }
    const c = { ...r.cfg }, lab = { ...(S.settings.lab || {}) }, bag = { ...(S.settings.bag || {}) };
    const link = R.gameLink();
    const d0 = new Date(); d0.setUTCHours(0, 0, 0, 0);
    const T = S.trades || [];
    const openT = T.filter((t) => !['vendido', 'cancelado', 'falhou'].includes(t.status));
    const used = sum(openT, (t) => t.buyPrice || 0);
    const todays = T.filter((t) => t.auto && t.openedAt >= d0.getTime() && t.status !== 'falhou');
    const spent = sum(todays, (t) => t.buyPrice || 0);
    const lastRun = r.log.find((e) => e.kind === 'feito' || e.kind === 'plano' || e.kind === 'simulado');
    const active = S.listings.filter((l) => l.status === 'ATIVA').length;
    const state = !c.on ? ['off', '○ Desligado', 'Nada é feito sozinho.'] : c.dry ? ['dry', '◐ Simulando', 'Calcula e registra o que faria, sem mexer em nada.'] : ['on', '● Ligado', 'Comprando, anunciando e reprecificando sozinho.'];
    const meter = (a, b) => { const p = b ? Math.min(1, a / b) : 0; return `<div class="meter"><i class="${p > 0.9 ? 'bad' : p > 0.7 ? 'warn' : ''}" style="width:${Math.round(p * 100)}%"></i></div>`; };
    const slider = (id, label, val, min, max, step, fmt, hint) => `<div class="knob"><label for="${id}"><span>${label}</span><b id="${id}-v">${fmt(val)}</b></label><input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${val}">${hint ? `<small>${hint}</small>` : ''}</div>`;
    const num = (id, label, val, hint) => `<label class="nk" for="${id}"><span>${label}${hint ? `<small>${hint}</small>` : ''}</span><input type="number" id="${id}" value="${val ?? ''}" min="0" step="10000"></label>`;
    const sel = (id, label, val, opts, fmt = (x) => x) => `<label class="nk" for="${id}"><span>${label}</span><select id="${id}">${opts.map((o) => `<option value="${o}" ${String(o) === String(val) ? 'selected' : ''}>${fmt(o)}</option>`).join('')}</select></label>`;
    const sw = (id, on, label, sub) => `<label class="sw"><input type="checkbox" id="${id}" ${on ? 'checked' : ''}><i></i><span><b>${label}</b>${sub ? `<small>${sub}</small>` : ''}</span></label>`;
    const pc = (x) => Math.round(x * 100) + '%';
    const preset = presetOf(c);
    v.innerHTML = `
      ${viewHead('Piloto automático', 'Compra, anuncia e reprecifica sozinho. Você só ajusta a estratégia; muda a partir do próximo ciclo')}
      <div class="pilot-hero ${state[0]}">
        <div class="ph-state"><div class="ph-big">${state[1]}</div><div class="muted small">${state[2]}</div>
          <div class="ph-btns">
            <button class="btn sm ${c.on && !c.dry ? 'primary' : ''}" data-pmode="on">Ligar</button>
            <button class="btn sm ${c.on && c.dry ? 'primary' : ''}" data-pmode="dry">Só simular</button>
            <button class="btn sm ${!c.on ? 'primary' : ''}" data-pmode="off">Desligar</button>
          </div>
          ${(() => { const alive = link || (lastRun && Date.now() - lastRun.at < 2.5 * c.everyMin * 60000); return `<div class="small ${alive ? '' : 'warn-t'}" style="margin-top:8px">${alive ? `🟢 Rodando: último ciclo há ${dur(Date.now() - lastRun.at)}` : '⚠ Sem ciclos recentes: o piloto só roda com o jogo aberto pelo RCI Sync'}</div>`; })()}
        </div>
        ${(() => { const fl = r.flaggedBag; if (!fl) return ''; const listed = Object.entries(r.flags || {}).filter(([, v]) => v === 'vender').length;
          return `<div class="note" style="grid-column:1/-1;margin:0">🏷️ <b>Marcados "vender" na mochila:</b> ${fl.length ? fl.map((e) => `${esc(e.nome)}${e.refino ? ' +' + e.refino : ''} <span class="muted">(${(e.opcoes || []).map((o) => esc(o.texto || o)).join(', ') || 'sem runas'})</span>: <b>${esc(e.why)}</b>`).join(' · ') : `nenhum na mochila agora${listed ? ' (os marcados já estão anunciados)' : ''}`}</div>`; })()}
        ${(r.relist || []).length ? `<div class="note" style="grid-column:1/-1;margin:0">⏳ <b>${r.relist.length} item(ns) saíram do mercado num ajuste de preço e estão sendo reanunciados</b> (o piloto coleta o Correio e tenta de novo a cada ciclo; enquanto isso não muda outros preços): ${r.relist.map((e) => `${esc(e.nome)} a ${zs(e.to)}${e.tries ? ` <span class="muted">(${e.tries} tentativa(s))</span>` : ''}`).join(' · ')}</div>` : ''}
        <div class="ph-kpis">
          ${tile('Ações hoje', `${r.today} <small class="muted">/ ${c.maxDay}</small>`, meter(r.today, c.maxDay))}
          ${tile('Último ciclo', lastRun ? dur(Date.now() - lastRun.at) + ' atrás' : '–', `a cada ~${c.everyMin} min`)}
          ${tile('Compras hoje', `${todays.length} <small class="muted">/ ${c.maxBuysDay}</small>`, `${zs(spent)} de ${zs(c.maxSpendDay)}` + meter(spent, c.maxSpendDay))}
          ${tile('Capital em posições', zs(used), `de ${zs(lab.budget)} · ${openT.length}/${lab.maxPositions} posições` + meter(used, lab.budget))}
          ${tile('Anúncios ativos', `${active} <small class="muted">/ ${hasAlt() ? 100 : 50}</small>`, hasAlt() ? '50 por conta' : `deixa ${c.keepFree} vagas livres`)}
          ${capitalTiles()}
        </div>
      </div>

      ${(() => { const m = r.multi; if (!m) return '';
        const a = m.alt || {}, bud = (b) => b ? `${b.used}/${b.limit} anúncios novos em 24 h${b.left <= 0 ? ' · <b class="warn-t">no limite</b>' : ''}` : '–';
        const st = !m.altId ? 'Abra o jogo da conta 2 (outro perfil do Chrome) e clique no RCI Sync lá: ela aparece aqui sozinha.'
          : `<b>${esc(a.nome || 'personagem ' + m.altId)}</b> · ${a.online ? '🟢 online' : '⚪ sem contato há ' + (a.seenAt ? dur(Date.now() - a.seenAt) : 'sempre')} · zeny ${a.zeny != null ? zs(a.zeny) : '?'} · ${a.listings || 0} anúncios · ${bud(a.budget)}`;
        return card('👥 Conta 2', 'Mais vagas de anúncio: a principal fica com as peças caras, a conta 2 com as médias', `
          ${sw('p-multi', m.on, 'Usar a conta 2', `principal compra revenda ≥ ${zs(m.mainMin)}; conta 2 compra ${zs(m.altMin)} a ${zs(m.altMax)} com o zeny dela (até ${m.altMaxBuysDay}/dia, ${zs(m.altMaxPerItem)} por item)`)}
          <div class="small" style="margin:6px 0">Principal: ${bud(m.budget)}</div>
          <div class="small">${st}</div>
          ${(m.transfers || []).length ? `<div class="note" style="margin-top:8px">📦 <b>Troque para a conta 2 no jogo</b> (a principal chegou ao limite de anúncios): ${m.transfers.map((t) => `${esc(t.nome)}${t.refino ? ' +' + t.refino : ''} <span class="muted">(${t.opcoes.map(esc).join(', ')})</span>`).join(' · ')}<br><span class="muted small">Quando chegar na mochila da conta 2, ela reconhece pelo item e runas e anuncia sozinha.</span></div>` : ''}
          ${(r.alerts || []).length ? `<details style="margin-top:8px"><summary class="small">Alertas recentes (${r.alerts.length})</summary><div class="small">${r.alerts.slice(0, 15).map((x) => `<div>${new Date(x.at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })} ${esc(x.text)}</div>`).join('')}</div></details>` : ''}`, { cls: 'tight' }); })()}

      <div class="grid g2" style="margin-top:16px">
        ${card('🏷️ Vender', 'Como o piloto precifica seus anúncios de equipamento', `
          ${sw('p-fast', c.fast !== false, 'Reprecificar meus anúncios', 'inclui os que você anunciar no jogo; use 🔒 na prévia para um anúncio ficar como está')}
          <div class="seg pseg" role="group" aria-label="Estratégia">${SELL_PRESETS.map((p) => `<button data-preset="${p.k}" class="${preset === p.k ? 'on' : ''}"><b>${p.label}</b><small>${p.sub}</small></button>`).join('')}<button data-preset="custom" class="${preset === 'custom' ? 'on' : ''}"><b>Personalizado</b><small>seus valores</small></button></div>
          ${slider('k-start', 'Preço inicial', c.sellStart ?? 0.85, 0.6, 1.3, 0.01, pc, 'em relação ao valor do item (vendas iguais, ou o modelo); nunca acima do rival igual ou melhor')}
          ${slider('k-drop', 'Corte por dia sem vender', c.sellDrop ?? 0.12, 0, 0.3, 0.01, pc, 'aplicado a cada 24 h que o anúncio fica parado')}
          ${slider('k-step', 'Maior corte de uma vez', c.maxStep ?? 0.3, 0.05, 0.6, 0.01, pc, 'protege contra um valor errado; o mercado responde antes do próximo corte')}
          ${sw('p-raise', c.raise !== false, 'Subir preços muito abaixo do valor', 'só com evidência: 2+ vendas iguais ou um rival à venda')}
          <div class="nks">
            ${num('p-min', 'Preço mínimo dos seus itens', bag.listMin ?? 400000, 'nunca vende abaixo disso; compras do piloto: custo ÷ 0,95')}
            ${sel('p-list', 'Anunciar itens da mochila', c.maxList, [0, 2, 4, 8], (x) => (+x ? `até ${x} por ciclo` : 'não'))}
          </div>`)}
        ${card('🛒 Comprar', 'Ofertas do scanner que o piloto compra para revender', `
          ${sw('p-buy', c.autoBuy !== false, 'Comprar ofertas automaticamente', 'equipamento com stat forte abaixo do valor; cartas/consumíveis abaixo da média de 3 dias')}
          ${slider('k-roi', 'Lucro mínimo esperado', c.buyMinRoi ?? 0.9, 0.2, 3, 0.05, pc, 'depois da taxa, sobre o preço de compra; maior = menos compras, mais seguras')}
          <div class="nks">
            ${num('p-budget', 'Capital total em posições', lab.budget)}
            ${num('p-per', 'Máximo por item', lab.maxPerItem)}
            ${num('p-spend', 'Gasto máximo por dia', c.maxSpendDay)}
            ${sel('p-buys', 'Compras por dia', c.maxBuysDay, [0, 3, 6, 10, 15, 20, 30])}
            ${sel('p-pos', 'Posições abertas ao mesmo tempo', lab.maxPositions, [5, 10, 15, 20, 30, 40, 50, 80, 120, 150])}
          </div>`)}
      </div>
      ${card('⏱️ Ritmo e limites', '', `<div class="nks row">
        ${sel('p-every', 'Ciclo a cada', c.everyMin, [20, 30, 45, 60, 90, 120], (x) => x + ' min')}
        ${sel('p-rep', 'Ajustes de preço por ciclo', c.maxReprice, [2, 4, 6, 8, 12, 20])}
        ${sel('p-day', 'Ações por dia (máx.)', c.maxDay, [30, 60, 100, 150, 200, 300])}
        ${sel('p-free', 'Vagas livres de anúncio', c.keepFree, [0, 2, 4, 6])}
      </div>`, { cls: 'tight' })}
      ${card('Próximos ajustes de preço', 'Prévia com a estratégia acima, usando a última leitura de cada item; muda enquanto você mexe', '<div id="p-prev"></div>', { id: 'p-prev-card' })}
      <details class="card"><summary>Registro do piloto <span class="muted small">(${r.log.length})</span></summary>${pilotLog(r.log)}</details>
      <p class="muted small">Nunca mexe em: itens travados no inventário, Moedas de MVP, consumíveis seus, nem no que estiver com 🔒. Itens que você anunciar no jogo entram no piloto sozinhos no próximo sync.</p>`;

    // saving: one debounced write per burst of changes; the preview follows the sliders live
    const pending = { auto: {}, lab: {}, bag: {}, multi: {} };
    const save = (grp, obj) => {
      Object.assign(pending[grp], obj); clearTimeout(pilotSave);
      pilotSave = setTimeout(async () => {
        const body = Object.fromEntries(Object.entries(pending).filter(([, o]) => Object.keys(o).length));
        pending.auto = {}; pending.lab = {}; pending.bag = {}; pending.multi = {};
        try { const r2 = await api('/api/settings', body); S.settings = r2.settings; toast('Piloto: salvo ✓ (vale no próximo ciclo)'); } catch (e) { toast('Não salvou: ' + e.message); }
      }, 450);
    };
    const knobs = () => ({ sellStart: +$('#k-start').value, sellDrop: +$('#k-drop').value, maxStep: +$('#k-step').value, raise: $('#p-raise').checked });
    const segSync = () => { const k = presetOf(knobs()); v.querySelectorAll('[data-preset]').forEach((b) => b.classList.toggle('on', b.dataset.preset === k)); };
    const prev = () => { clearTimeout(pilotPrev); pilotPrev = setTimeout(() => loadPreview(knobs()), 220); };
    for (const [id, key] of [['k-start', 'sellStart'], ['k-drop', 'sellDrop'], ['k-step', 'maxStep']]) {
      const el = $('#' + id);
      el.oninput = () => { $('#' + id + '-v').textContent = pc(+el.value); segSync(); prev(); };
      el.onchange = () => save('auto', { [key]: +el.value });
    }
    v.querySelectorAll('[data-preset]').forEach((b) => (b.onclick = () => {
      const p = SELL_PRESETS.find((x) => x.k === b.dataset.preset); if (!p) return;
      for (const [id, key] of [['k-start', 'sellStart'], ['k-drop', 'sellDrop'], ['k-step', 'maxStep']]) { $('#' + id).value = p.v[key]; $('#' + id + '-v').textContent = pc(p.v[key]); }
      segSync(); prev(); save('auto', p.v);
    }));
    $('#p-raise').onchange = () => { prev(); save('auto', { raise: $('#p-raise').checked }); };
    $('#p-fast').onchange = () => save('auto', { fast: $('#p-fast').checked });
    $('#p-buy').onchange = () => save('auto', { autoBuy: $('#p-buy').checked });
    if ($('#p-multi')) $('#p-multi').onchange = () => save('multi', { on: $('#p-multi').checked });
    $('#k-roi').oninput = () => { $('#k-roi-v').textContent = pc(+$('#k-roi').value); };
    $('#k-roi').onchange = () => save('auto', { buyMinRoi: +$('#k-roi').value });
    $('#p-min').onchange = () => { const x = Math.max(0, +$('#p-min').value || 0); save('bag', { listMin: x }); save('auto', { minNet: x }); prev(); };
    const numIn = (id, grp, key) => { $('#' + id).onchange = () => save(grp, { [key]: Math.max(0, +$('#' + id).value || 0) }); };
    numIn('p-budget', 'lab', 'budget'); numIn('p-per', 'lab', 'maxPerItem'); numIn('p-spend', 'auto', 'maxSpendDay');
    for (const [id, grp, key] of [['p-list', 'auto', 'maxList'], ['p-buys', 'auto', 'maxBuysDay'], ['p-pos', 'lab', 'maxPositions'], ['p-every', 'auto', 'everyMin'], ['p-rep', 'auto', 'maxReprice'], ['p-day', 'auto', 'maxDay'], ['p-free', 'auto', 'keepFree']])
      $('#' + id).onchange = () => save(grp, { [key]: +$('#' + id).value });
    v.querySelectorAll('[data-pmode]').forEach((b) => (b.onclick = async () => {
      const m = b.dataset.pmode;
      if (m === 'on' && !(c.on && !c.dry) && !confirm('Ligar o piloto de verdade?\n\nEle vai comprar ofertas, anunciar itens da mochila e mudar preços sozinho, dentro dos limites desta página. Itens travados, Moedas de MVP e anúncios com 🔒 nunca são tocados.')) return;
      const r2 = await api('/api/settings', { auto: { on: m !== 'off', dry: m === 'dry' } }); S.settings = r2.settings; renderPiloto();
    }));
    paintPreview(pv);
  }
  async function loadPreview(k) {
    const q = new URLSearchParams({ sellStart: k.sellStart, sellDrop: k.sellDrop, maxStep: k.maxStep, raise: k.raise ? 1 : 0 });
    const pv = await api('/api/auto/preview?' + q).catch(() => null);
    if (isView('piloto')) paintPreview(pv);
  }
  function paintPreview(pv) {
    const box = $('#p-prev'); if (!box) return;
    if (!pv) { box.innerHTML = '<div class="empty">Prévia indisponível.</div>'; return; }
    const order = { baixar: 0, subir: 1, espera: 2, ok: 3, manter: 4 };
    const rows = [...pv.rows].sort((a, b) => order[a.state] - order[b.state] || (b.from - (b.to || b.from)) - (a.from - (a.to || a.from)));
    const n = (s) => rows.filter((x) => x.state === s).length;
    const chip = { baixar: '<span class="chip warn">↓ baixar</span>', subir: '<span class="chip good">↑ subir</span>', espera: '<span class="chip">⏳ espera</span>', ok: '<span class="chip">✓ no preço</span>', manter: '<span class="chip acc">🔒 manter</span>' };
    box.innerHTML = `<div class="pv-sum">${['baixar', 'subir', 'espera', 'ok', 'manter'].map((s) => `<span>${chip[s]} <b>${n(s)}</b></span>`).join('')}</div>
      ${rows.length ? `<div class="tw tall"><table><thead><tr><th>Item</th><th class="num">Agora</th><th class="num">Novo</th><th class="num">Mudança</th><th class="num">Valor</th><th class="num">Rival</th><th>Por quê</th><th></th></tr></thead><tbody>
      ${rows.map((x) => `<tr class="click" data-item="${x.itemId}"><td>${itemCell(x.nome, x.icone, { refino: x.refino, opcoes: x.opcoes, precoMinor: x.from })}${x.lab ? ' <span class="chip acc">lab</span>' : ''}</td>
        <td class="num">${z(x.from)}</td><td class="num"><b>${x.to ? z(x.to) : '–'}</b></td><td class="num ${x.to ? (x.to > x.from ? 'up' : 'down') : ''}">${x.to ? pct(x.to / x.from - 1) : ''}</td>
        <td class="num">${zs(x.value)}</td><td class="num">${zs(x.rival)}</td><td>${chip[x.state]} <span class="small muted">${esc(x.why || '')}</span></td>
        <td><button class="iconbtn sm ${x.state === 'manter' ? 'on' : ''}" data-keep="${esc(x.key)}" data-on="${x.state === 'manter' ? 1 : 0}" title="${x.state === 'manter' ? 'liberar para o piloto' : 'manter este anúncio como está (o piloto não mexe)'}" aria-label="manter">${x.state === 'manter' ? '🔒' : '🔓'}</button></td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">Nenhum anúncio de equipamento ativo.</div>'}`;
    box.querySelectorAll('[data-keep]').forEach((b) => (b.onclick = async (e) => {
      e.stopPropagation();
      await api('/api/flags', { key: b.dataset.keep, flag: b.dataset.on === '1' ? null : 'manter' });
      toast(b.dataset.on === '1' ? 'Liberado para o piloto' : 'Mantido: o piloto não mexe neste anúncio');
      loadPreview({ sellStart: +($('#k-start')?.value || 0.85), sellDrop: +($('#k-drop')?.value || 0.12), maxStep: +($('#k-step')?.value || 0.3), raise: $('#p-raise')?.checked !== false });
    }));
  }
  function pilotLog(log) {
    const kind = { simulado: 'warn', plano: '', feito: 'good' };
    const actTxt = (a) => `${{ reprice: a.to > a.from ? 'subir' : 'baixar', list: 'anunciar', pull: 'retirar', buy: 'comprar', listbuy: 'anunciar compra' }[a.type] || a.type} ${esc(a.nome || '')}${a.to ? ' a ' + z(a.to) : ''}${a.from ? ' (era ' + z(a.from) + ')' : ''}${a.ok === false ? ' ✖ ' + esc(a.error || '') : a.ok ? ' ✔' : ''}${a.why ? ` <span class="muted">· ${esc(a.why)}</span>` : ''}`;
    const L = log.filter((e) => (e.actions || e.results || []).length || e.text).slice(0, 40);
    return L.length ? `<div class="tw mid"><table><tbody>${L.map((e) => `<tr><td class="num small nowrap">${dt(e.at)}</td><td><span class="chip ${kind[e.kind] || ''}">${e.kind}</span></td>
      <td class="small" style="white-space:normal">${(e.actions || e.results || []).map(actTxt).join('<br>') || esc(e.text || '')}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">Nenhuma ação ainda.</div>';
  }

  /* sell simulator (from Vender: "curva" / "Simulador") */
  const parseRunes = (txt) => String(txt || '').split(/[,;\n]/).map((s) => s.trim()).filter(Boolean).map((t) => ({ texto: t }));
  function openSim(id) {
    const sm = ui.sim;
    if (id) { sm.id = id; sm.custom = null; }
    const active = S.listings.filter((l) => l.status === 'ATIVA');
    if (sm.H == null) sm.H = patience();
    if (sm.k == null) sm.k = +(S.sim?.k || 2.5).toFixed(1);
    if (sm.hold == null) sm.hold = holdPref();
    if (!sm.id && !sm.custom && active[0]) sm.id = active[0].id;
    const gearNames = [...byId.values()].filter((r) => GEAR.includes(r.categoria)).map((r) => r.nome).sort();
    openDrawer('sim', `<div><h2 id="drawer-title">Simulador de venda</h2><div class="muted small">Preço × chance de vender no prazo</div></div>`, `
      <div class="card">
        <div class="toolbar">
          <select id="sim-pick" style="max-width:100%" aria-label="Anúncio"><option value="">— item personalizado —</option>${active.map((l) => `<option value="${esc(l.id)}" ${l.id === sm.id ? 'selected' : ''}>${esc(l.nome)}${l.refino ? ' +' + l.refino : ''} · ${esc(optText(l.opcoes) || 'sem runas')} · ${z(l.precoMinor / (l.quantidade || 1))}</option>`).join('')}</select>
        </div>
        <div class="toolbar" id="sim-custom" ${sm.id ? 'hidden' : ''}>
          <input id="sim-item" type="text" list="gear-names" placeholder="Item (ex: Manteau)" value="${esc(sm.custom?.nome || '')}" style="width:190px" aria-label="Item">
          <input id="sim-runes" type="text" placeholder="Runas (ex: ATQ +6, Crítico +2)" value="${esc(sm.custom?.runes || '')}" style="width:230px" aria-label="Runas">
          <input id="sim-ref" type="number" min="0" max="10" value="${sm.custom?.refino || 0}" style="width:70px" title="refino" aria-label="Refino">
          <button class="btn" id="sim-go">Calcular</button>
          <datalist id="gear-names">${gearNames.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
        </div>
        <div class="toolbar">
          <label class="small muted">Paciência <input type="range" id="sim-H" min="1" max="60" value="${sm.H}"> <b id="sim-Hv">${sm.H} dias</b></label>
          <label class="small muted" title="quanto a chance de venda cai quando o preço sobe">Sensibilidade k <input type="range" id="sim-k" min="0.5" max="6" step="0.1" value="${sm.k}"> <b id="sim-kv">${sm.k}</b></label>
          <label class="small muted" title="se não vender no prazo, quanto vale continuar com o item">Ficar com o item vale <input type="range" id="sim-hold" min="0" max="1" step="0.05" value="${sm.hold}"> <b id="sim-holdv">${Math.round(sm.hold * 100)}%</b></label>
        </div>
        <div class="muted small">${S.sim?.assumed ? 'k ainda é uma hipótese: calibra sozinho depois de alguns estudos diários.' : `k calibrado: ${(S.sim?.k || 0).toFixed(2)} (${S.sim?.n} anúncios)`}</div>
      </div>
      <div id="sim-out" style="margin-top:16px">${skel(300)}</div>`);
    const go = () => runSim().catch((e) => ($('#sim-out').innerHTML = `<div class="empty">${esc(e.message)}</div>`));
    $('#sim-pick').onchange = (e) => { sm.id = e.target.value || null; $('#sim-custom').hidden = !!sm.id; if (sm.id) go(); };
    $('#sim-go').onclick = () => { sm.custom = { nome: $('#sim-item').value, runes: $('#sim-runes').value, refino: +$('#sim-ref').value || 0 }; sm.id = null; go(); };
    $('#sim-H').oninput = (e) => { sm.H = +e.target.value; $('#sim-Hv').textContent = sm.H + ' dias'; go(); };
    $('#sim-k').oninput = (e) => { sm.k = +e.target.value; $('#sim-kv').textContent = sm.k; go(); };
    $('#sim-hold').oninput = (e) => { sm.hold = +e.target.value; localStorage.rciHold = sm.hold; $('#sim-holdv').textContent = Math.round(sm.hold * 100) + '%'; go(); };
    go();
  }
  async function runSim() {
    const sm = ui.sim, out = $('#sim-out');
    let inp, title, mine = null, parts = [], comps = [], fairInfo = null;
    if (sm.id) {
      const L = S.listings.find((l) => l.id === sm.id);
      if (!L) { out.innerHTML = '<div class="empty">Escolha um anúncio.</div>'; return; }
      const a = analyzeListing(L);
      inp = pricingInputs(a);
      mine = a.myUnit; title = `${L.nome}${L.refino ? ' +' + L.refino : ''} · ${optText(L.opcoes) || 'sem runas'}`;
      fairInfo = inp.fm; parts = inp.fm?.parts || []; sm.subs = inp.fm?.subs || [];
      comps = (a.det?.anuncios || []).filter((x) => !x.minha && (x.refino || 0) === (L.refino || 0) && sameCards(x.cartas, L.cartas) && atLeastAsGood(x.opcoes, L.opcoes));
    } else if (sm.custom && sm.custom.nome) {
      const row = [...byId.values()].find((r) => r.nome.toLowerCase() === sm.custom.nome.toLowerCase()) || [...byId.values()].find((r) => r.nome.toLowerCase().includes(sm.custom.nome.toLowerCase()));
      if (!row) { out.innerHTML = '<div class="empty">Item não encontrado.</div>'; return; }
      const opcoes = parseRunes(sm.custom.runes);
      const r = await api('/api/fair', { itemId: row.itemId, refino: sm.custom.refino, opcoes, cartas: [] });
      if (!r.fair) { out.innerHTML = '<div class="empty">Sem modelo para o slot deste item ainda.</div>'; return; }
      fairInfo = r.fair; parts = r.fair.parts; sm.subs = r.fair.subs || [];
      comps = (r.comps || []).filter((x) => (x.refino || 0) === sm.custom.refino && atLeastAsGood(x.opcoes, opcoes));
      const sub0 = (r.fair.subs || []).find((x) => !x.sameItem);
      const minS = [comps.length ? Math.min(...comps.map(unitOf)) : null, sub0?.adj].filter((x) => x != null).reduce((a, b) => Math.min(a, b), Infinity);
      inp = { F: r.fair.value, h0: Math.max(0.002, r.hazard?.h0 || 0.01), S: isFinite(minS) ? minS : null, gear: true };
      title = `${row.nome}${sm.custom.refino ? ' +' + sm.custom.refino : ''} · ${opcoes.map((o) => o.texto).join(', ') || 'sem runas'}`;
    } else { out.innerHTML = '<div class="empty">Escolha um anúncio ou descreva um item.</div>'; return; }
    inp = { ...inp, H: sm.H, k: sm.k, hold: sm.hold };
    const c = simCurve(inp);
    const best = { p: niceDown(c.target.p) };
    const bestE = evalAt(inp, best.p), cur = mine ? evalAt(inp, mine) : null;
    const evBest = evalAt(inp, niceDown(c.best.p));
    const ladder = [0.6, 0.8, 1, 1.25, 1.5, 2, 3].map((r) => inp.F * r).concat(inp.S ? [inp.S - 1] : []).concat(mine ? [mine] : []).concat([best.p]).sort((a, b) => a - b);
    out.innerHTML = `
      <h3 style="margin-bottom:10px">${esc(title)}</h3>
      <div class="kpis">
        ${tile('Valor justo (modelo)', z(inp.F), fairInfo ? `base ${zs(fairInfo.base)} · confiança ${fairInfo.confidence}${fairInfo.capped ? ' · limitado ao p90' : ''}` : 'média 7d do item')}
        ${tile('Velocidade do item', (inp.h0 * 100).toFixed(1).replace('.', ',') + '%', 'chance/dia no valor justo')}
        ${tile('Similar mais barato', z(inp.S), `${comps.length} similares (igual ou melhor)`)}
        ${tile(`Sugerido (${Math.round(targetP() * 100)}% em ${inp.H}d)`, z(best.p), `${pct(bestE.P, false)} de chance · ~${dur(bestE.days * DAY)}${c.target.floored ? ' · no piso de 60%' : ''}`)}
        ${tile('Máximo valor esperado', z(evBest.p), `${pct(evBest.P, false)} de chance · aposta em esperar`)}
        ${cur ? tile('Seu preço', z(mine), `${pct(cur.P, false)} em ${inp.H}d · ~${dur(cur.days * DAY)}`) : ''}
      </div>
      ${fairInfo?.bySales ? `<p class="small"><span class="chip warn">limitado por vendas reais</span> o modelo dava ${z(fairInfo.modelValue)}, mas as vendas do item ficam em ${z(fairInfo.bySales)}; o valor justo foi limitado a 3× isso.</p>` : ''}
      ${fairInfo?.bySubstitute ? `<p class="small"><span class="chip warn">limitado por substituto</span> ${esc(fairInfo.bySubstitute.nome)} com runas iguais ou melhores está a ${z(fairInfo.bySubstitute.unit)} (≈ ${z(fairInfo.bySubstitute.adj)} ajustado pela base).</p>` : ''}
      ${parts.length ? `<p class="small muted">Valor justo = base ${zs(fairInfo.base)} ${parts.map((p) => `× (1 ${p.pct >= 0 ? '+' : '−'} ${Math.abs(Math.round(p.pct * 100))}% ${esc(p.stat)} ${+(+p.value).toFixed(1)})`).join(' ')}</p>` : ''}
      ${card(`Chance de vender em ${inp.H} dias, por preço`, 'Escala de preço logarítmica · linhas verticais: sugerido, seu preço, similar mais barato', `${Charts.legend([{ name: 'chance', color: C1, line: true }])}<div id="ch-p"></div>`)}
      ${card(`Valor esperado em ${inp.H} dias, por preço`, 'Líquido se vender × chance + valor de ficar com o item se não vender', '<div id="ch-ev"></div>')}
      ${(sm.subs || []).length ? `<details class="card" ${fairInfo?.bySubstitute ? 'open' : ''}><summary>Alternativas no mesmo slot (${sm.subs.length})</summary><div class="tw"><table><thead><tr><th>Item</th><th class="num">Pede</th><th class="num">Base vs a sua</th><th class="num">Equivale a</th></tr></thead><tbody>
        ${sm.subs.map((x) => `<tr><td>${itemCell(x.nome || '#' + x.itemId, x.icone, { refino: x.refino, opcoes: x.opcoes }, x.itemId)}</td><td class="num">${z(x.unit)}</td><td class="num">${x.sameItem ? 'mesmo item' : pct(1 / x.ratio - 1)}</td><td class="num">${z(x.adj)}${x.outlier ? ' <span class="chip" title="pedido abaixo de 25% das vendas reais do próprio item">ignorado</span>' : ''}</td></tr>`).join('')}</tbody></table></div></details>` : ''}
      ${card('Escada de preços', '', `<div class="tw"><table><thead><tr><th class="num">Preço</th><th class="num">vs justo</th><th class="num">Chance em ${inp.H}d</th><th class="num">Tempo esperado</th><th class="num">Líquido × chance</th><th class="num">Valor esperado</th><th></th></tr></thead><tbody>
        ${ladder.map((p) => { const e = evalAt(inp, p); return `<tr class="${Math.abs(p - best.p) < 1 ? 'hl' : ''}"><td class="num">${z(p)}</td><td class="num">${pct(p / inp.F - 1)}</td><td class="num">${pct(e.P, false)}</td><td class="num">${dur(e.days * DAY)}</td><td class="num">${z(e.sold)}</td><td class="num">${z(e.ev)}</td><td class="small muted">${Math.abs(p - best.p) < 1 ? 'sugerido' : mine && Math.abs(p - mine) < 1 ? 'seu preço' : inp.S && Math.abs(p - (inp.S - 1)) < 1 ? '1 abaixo do similar' : ''}</td></tr>`; }).join('')}
      </tbody></table></div><p class="muted small">Chance diária = velocidade do item × (preço / justo)<sup>−k</sup>, cortada para 30% acima do similar mais barato. Valor esperado = 95% do preço × chance + (1 − chance) × ${Math.round(inp.hold * 100)}% do valor justo.</p>`)}`;
    const marks = [{ t: best.p, label: 'sugerido', color: 'var(--accent)' }, ...(mine ? [{ t: mine, label: 'seu', color: 'var(--text-2)', dash: true, row: 1 }] : []), ...(inp.S ? [{ t: inp.S, label: 'similar', color: 'var(--bad)', dash: true, row: 2 }] : [])];
    const tipP = (t, ps) => Charts.head('preço ' + esc(z(t))) + (ps[0] ? Charts.row(C1, pct(ps[0].v, false), `de chance em ${inp.H}d`) + `<div class="tt-s">${ps[0].sub}</div>` : '');
    Charts.lines($('#ch-p'), [{ name: 'chance', color: C1, pts: c.pts.map((p) => ({ t: p.p, v: p.P, sub: `~${dur(p.days * DAY)} · valor esperado ${zs(p.ev)}` })) }], { numericX: true, logX: true, marks, height: 220, yMax: 1, yFmt: (x) => Math.round(x * 100) + '%', tipFor: tipP, aria: 'Chance de vender por preço' });
    Charts.lines($('#ch-ev'), [{ name: 'valor esperado', color: C3, pts: c.pts.map((p) => ({ t: p.p, v: p.ev, sub: `${pct(p.P, false)} de chance em ${inp.H}d` })) }], { numericX: true, logX: true, marks: [...marks, { t: evBest.p, label: 'máx. valor', color: C3, dash: true, row: 3 }], height: 220,
      tipFor: (t, ps) => Charts.head('preço ' + esc(z(t))) + (ps[0] ? Charts.row(C3, z(ps[0].v), 'valor esperado') + `<div class="tt-s">${ps[0].sub}</div>` : ''), aria: 'Valor esperado por preço' });
  }

  /* ---------------- misc ---------------- */
  async function toggleWatch(id) {
    const w = { ...(S.settings.watch || {}) };
    if (w[id]) delete w[id]; else w[id] = { at: Date.now() };
    const r = await api('/api/settings', { watch: w });
    S.settings = r.settings; S.plan = r.plan;
    toast(w[id] ? '★ Favoritado: entra no scan detalhado' : 'Removido dos favoritos');
  }
  function downloadCsv(name, head, rows) {
    const q = (x) => { const s = String(x ?? ''); return /[",;\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const blob = new Blob(['﻿' + [head, ...rows].map((r) => r.map(q).join(';')).join('\n')], { type: 'text/csv' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  let toastT;
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 2400); }

  /* ---------------- events ---------------- */
  let lastRenderKey = '';
  function onHash() {
    parseHash();
    const k = vkey() + '|' + FKEYS.map((x) => F[x] || '').join('|');
    if (S && k !== lastRenderKey) { lastRenderKey = k; render(); }
    else paintHeader();
    // item drawer from the hash
    if (route.i && S) { if (drawerKind !== 'item' || $('#drawer').dataset.id !== route.i) { $('#drawer').dataset.id = route.i; showItem(route.i); } }
    else if (drawerKind === 'item') { $('#drawer').hidden = true; drawerKind = null; $('#drawer').dataset.id = ''; }
  }
  addEventListener('hashchange', onHash);
  document.addEventListener('click', async (e) => {
    const star = e.target.closest('[data-star]');
    if (star) { e.stopPropagation(); e.preventDefault(); await toggleWatch(star.dataset.star); star.classList.toggle('on'); return; }
    const oi = e.target.closest('[data-open-item]'); if (oi) { openItem(oi.dataset.openItem); return; }
    const sim = e.target.closest('[data-sim]'); if (sim) { e.stopPropagation(); openSim(sim.dataset.sim || null); return; }
    const fk = e.target.closest('[data-fk]'); if (fk && !e.target.closest('button, input, select, a')) { setF(fk.dataset.fk, fk.dataset.fv, !fk.dataset.fset); return; }
    const tr = e.target.closest('[data-item]');
    if (tr && tr.dataset.item && !e.target.closest('input, select, button:not([data-item]), a, label')) {
      const rel = e.target.closest('[data-ref]') || tr.querySelector('[data-ref]') || tr.closest('tr')?.querySelector('[data-ref]');
      const ref = rel ? refs.get(rel.dataset.ref) : null;
      ui.itemRef = ref && ref.itemId === String(tr.dataset.item) ? ref : null;
      ui.cmp = null;
      if (route.i === String(tr.dataset.item) && !$('#drawer').hidden) { $('#drawer').dataset.id = ''; onHash(); } else openItem(tr.dataset.item);
    }
  });
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
    if (e.key === 'Escape' && !$('#drawer').hidden) { closeDrawer(); return; }
    if (typing) return;
    if (e.key === '/') { e.preventDefault(); $('#gsearch')?.focus(); return; }
    if (e.key === 'Enter' && t && t.matches && t.matches('tr[data-fk], tr[data-item], .itemlink')) { e.preventDefault(); t.click(); }
  });
  // rows are keyboard-reachable
  new MutationObserver(() => { $$('#main tr.click[data-item]:not([tabindex]), #drawer tr.click[data-item]:not([tabindex])').forEach((r) => r.setAttribute('tabindex', '0')); }).observe(document.body, { childList: true, subtree: true });
  $('#drawer').addEventListener('click', (e) => { if (e.target.id === 'drawer') closeDrawer(); });
  $('#theme').onclick = () => {
    const light = document.documentElement.dataset.theme !== 'light';
    if (light) document.documentElement.dataset.theme = 'light'; else delete document.documentElement.dataset.theme;
    try { localStorage.rciTheme = light ? 'light' : 'dark'; } catch (err) {}
    render();
  };
  $('#reload').onclick = async () => { const b = $('#reload'); b.disabled = true; $('#main').classList.add('loading'); Object.keys(cache).forEach((k) => delete cache[k]); try { await load(); toast('Dados atualizados ✓'); } catch (e) { toast('Servidor offline'); } finally { b.disabled = false; $('#main').classList.remove('loading'); } };
  $('#linkpill').onclick = () => { if (R.active()) { const sb = $('#syncbar'); sb.hidden = !sb.hidden; } else go('config'); };
  document.addEventListener('visibilitychange', () => { if (!document.hidden && S) load().catch(() => {}); });
  let rz, lastW = innerWidth; addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { if (Math.abs(innerWidth - lastW) > 40) { lastW = innerWidth; render(); } }, 200); });
  // relay events
  R.on('reload', () => { drop('deals', 'opps'); load().catch(() => {}); });
  R.on('deals', () => { drop('deals'); if (route.view === 'comprar') renderDeals(); else api('/api/deals').then((d) => { cache.deals = { at: Date.now(), v: d }; paintHeader(); }).catch(() => {}); });
  R.on('lab', () => { if (route.view === 'comprar') load().catch(() => {}); });
  R.on('link', () => paintHeader());
  R.on('log', () => { if (route.view === 'config' && !$('#main input:focus')) { /* keep config log fresh without stealing focus */ const pre = $$('#main pre.code')[0]; if (pre && !pre.id) pre.textContent = R.lines().slice(-40).join('\n'); } });
  setInterval(paintHeader, 60000);

  /* ---------------- boot ---------------- */
  parseHash();
  paintFilterBar();
  paintHeader();
  $('#main').innerHTML = `<div class="kpis">${skel(96).repeat(4)}</div><div class="grid g3">${skel(280)}${skel(280)}</div>${skel(300)}`;
  (async function boot() {
    try {
      await load();
      lastRenderKey = vkey() + '|' + FKEYS.map((x) => F[x] || '').join('|');
      if (route.i) { $('#drawer').dataset.id = route.i; showItem(route.i); }
    } catch (e) {
      $('#main').innerHTML = `<div class="state" role="alert"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2 8.8a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M12 20h.01M3 3l18 18"/></svg>
        <h2>Servidor offline</h2><p>Não consegui falar com o servidor local do tracker (http://127.0.0.1:8777).<br>Abra o <b>Start-MarketTracker.bat</b> ou rode <code>node server.mjs</code> na pasta market-tracker.</p>
        <p class="muted small">${esc(e.message)} · tentando de novo a cada 8 s…</p><p><button class="btn primary" id="boot-retry">Tentar agora</button></p></div>`;
      $('#boot-retry').onclick = () => boot();
      clearTimeout(retryT); retryT = setTimeout(boot, 8000);
      paintHeader();
    }
  })();
})();
