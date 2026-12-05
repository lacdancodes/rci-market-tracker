/* RCI relay: the live link between the game tab (sync.js, opened by the RCI Sync bookmark) and this server.
   Self-contained on purpose: the UI never touches its message handling. It only
     - reads the #syncbar / #sync-title / #sync-log / #sync-close elements if they exist (log text is buffered otherwise),
     - exposes gameLink() / sendCmd() / pendingCount() for the UI's commands,
     - emits events the UI may listen to: 'reload' (data changed: reload state), 'deals', 'lab', 'link'.
   Message kinds, nonce and origin checks are the same as the dashboard's original receiver (public/legacy/app.js). */
(() => {
  'use strict';
  const GAME_ORIGIN = 'https://play.roclassicidle.com.br';
  const $ = (s) => document.querySelector(s);
  const bus = new EventTarget();
  const emit = (type, detail) => { try { bus.dispatchEvent(new CustomEvent(type, { detail })); } catch (e) {} };
  const short = (v) => (window.Charts ? Charts.short(v) : String(Math.round(v)));

  async function api(path, body) {
    const r = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
    if (!r.ok) throw new Error(path + ' → HTTP ' + r.status);
    return r.json();
  }

  /* ---------- commands to the game tab (reprice, pull, list, buy, peek, mine) ---------- */
  const gameLink = () => !!(window.opener && !window.opener.closed && sessionStorage.rciNonce);
  const pendingCmds = new Map();
  addEventListener('message', (e) => {
    if (e.origin !== GAME_ORIGIN || !e.data || e.data.rci !== 'data' || e.data.kind !== 'cmd-result') return;
    const p = e.data.payload || {}, res = pendingCmds.get(p.id);
    if (res) { pendingCmds.delete(p.id); res(p); emit('link'); }
  });
  function sendCmd(cmd, args) {
    return new Promise((resolve) => {
      if (!gameLink()) return resolve({ ok: false, error: 'Sem ligação com a aba do jogo: abra este painel pelo botão RCI Sync na aba do jogo.' });
      const id = Math.random().toString(36).slice(2);
      pendingCmds.set(id, resolve);
      window.opener.postMessage({ rci: 'cmd', nonce: sessionStorage.rciNonce, id, cmd, args }, GAME_ORIGIN);
      emit('link');
      setTimeout(() => { if (pendingCmds.has(id)) { pendingCmds.delete(id); resolve({ ok: false, error: 'O jogo não respondeu em 3 min (a aba do jogo foi recarregada? rode o RCI Sync de novo).' }); emit('link'); } }, 180000);
    });
  }

  /* ---------- sync bar (log) ---------- */
  const buf = [];
  const log = (t) => {
    const line = `${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}  ${t}`;
    buf.push(line); if (buf.length > 300) buf.shift();
    const p = $('#sync-log'); if (p) { p.textContent = buf.join('\n'); p.scrollTop = 1e9; }
    emit('log', line);
  };
  let titleText = '';
  const title = (t) => {
    titleText = t; const n = $('#sync-title'); if (n) n.textContent = t;
    const d = $('#syncbar .dot'); if (d) d.className = 'dot ' + (gameLink() ? 'good pulse' : 'warn');
    emit('link');
  };
  const showBar = () => { const b = $('#syncbar'); if (b) b.hidden = false; const c = $('#sync-close'); if (c) c.onclick = () => { b.hidden = true; }; };

  function notifyDeals(deals) {
    try {
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
      const strong = deals.filter((d) => d.tier === 'A' || d.profit >= 300000); if (!strong.length) return;
      const best = strong[0];   // the server sends them best first
      new Notification(`RCI: ${strong.length} oferta(s)`, { body: `${best.nome}${best.qty > 1 ? ' x' + best.qty : ''} por ${short(best.price)} · revenda ~${short(best.resale)} · lucro ~${short(best.profit)}`, tag: 'rci-deal' });
    } catch (e) {}
  }

  /* ---------- sync receiver (opened by the RCI Sync bookmark) ---------- */
  // the nonce survives a reload of this tab, so the watch mode keeps delivering
  const qs = new URLSearchParams(location.search);
  const boot = qs.get('boot');   // opened by the loader bookmark: send it the current sync code first
  // frame mode: an invisible copy inside the game tab itself (relay.html?frame=1); it talks to its parent, not an opener
  const FRAME = qs.get('frame') === '1' && window.parent !== window;
  const GAME = () => (FRAME ? window.parent : window.opener);
  const nonce = qs.get('sync') || boot || (window.opener ? sessionStorage.rciNonce : null);
  const resumed = !qs.get('sync') && !boot;
  if (nonce && !FRAME) sessionStorage.rciNonce = nonce;
  let started = false;

  /* getState(): the UI's current /api/state (or null); used for the plan sent with 'ready' and the watch flag */
  async function start(getState) {
    if (!nonce || started) return;
    started = true;
    if (!FRAME) {
      showBar();
      // drop ?sync / ?boot from the address bar (keeps the folder and the view hash)
      history.replaceState(null, '', location.pathname + location.hash);
    }
    if (!GAME()) { title('Sem ligação com o jogo'); log('Esta aba não foi aberta pelo botão RCI Sync. Use o botão na aba do jogo.'); return; }
    let queue = Promise.resolve(), summary = {};
    const post = (body) => (queue = queue.then(() => api('/api/ingest', body)).catch((e) => log('Erro ao salvar: ' + e.message)));
    addEventListener('message', (e) => {
      if (e.origin !== GAME_ORIGIN || !e.data || e.data.rci !== 'data' || e.data.nonce !== nonce) return;
      const { kind, payload } = e.data;
      if (kind === 'status') log(payload.text);
      else if (kind === 'market') post({ kind: 'market', ...payload });
      else if (kind === 'mine') post({ kind: 'mine', ...payload });
      else if (kind === 'details') post({ kind: 'details', list: payload.list });
      else if (kind === 'mails') post({ kind: 'mails', ...payload });
      else if (kind === 'runes-start' || kind === 'runes-chunk' || kind === 'runes-done') post({ kind, ...payload });
      else if (kind === 'tape') {
        post({ kind: 'tape', ...payload });
        const n = (payload.sales || []).length, m = (payload.sales || []).filter((x) => x.listing).length;
        log(`Vigia: ${n} vendas detectadas, ${m} com runas identificadas.`);
        title('Vigia ativa');
        queue.then(() => emit('reload'));
      }
      // bag advisor: the game tab asks for a verdict per bag item; answer straight back to it
      else if (kind === 'bag') {
        api('/api/bag', payload).then((r) => e.source && e.source.postMessage({ rci: 'bag', nonce, reqId: payload.reqId, verdicts: r.verdicts }, GAME_ORIGIN))
          .catch((err) => log('Erro no conselheiro da mochila: ' + err.message));
      }
      // deal scanner: the game tab sends what it just read; the server judges it; the verdict goes straight back
      else if (kind === 'deals') {
        api('/api/deals', payload).then((r) => {
          e.source && e.source.postMessage({ rci: 'deals', nonce, reqId: payload.reqId, deals: r.deals }, GAME_ORIGIN);
          if (r.deals.length) { log(`Scanner: ${r.deals.length} oferta(s) nova(s), veja em Comprar.`); notifyDeals(r.deals); }
          emit('deals');
        }).catch((err) => log('Erro no scanner: ' + err.message));
      }
      // autopilot: plan requests go to the server and the answer straight back to the game tab; results are logged
      else if (kind === 'auto') {
        api('/api/auto/plan', payload).then((plan) => e.source && e.source.postMessage({ rci: 'auto', nonce, reqId: payload.reqId, plan }, GAME_ORIGIN))
          .catch((err) => log('Erro no piloto automático: ' + err.message));
      }
      else if (kind === 'auto-report') {
        api('/api/auto/report', payload).then(() => { log(`Piloto: ${(payload.results || []).filter((r) => r.ok).length} ação(ões) feita(s).`); emit('lab'); }).catch(() => {});
      }
      // island Ajustes: the server validates, saves and answers with the fresh plan, which goes straight back to the game
      else if (kind === 'island-cfg') {
        api('/api/island', payload).then((r) => { e.source && e.source.postMessage({ rci: 'cfg', nonce, plan: r.plan }, GAME_ORIGIN); log('Ajustes mudados na ilha do jogo.'); emit('lab'); })
          .catch((err) => log('Erro ao salvar ajustes: ' + err.message));
      }
      // small request/answer calls from the game tab (which account it is; alerts + history every few minutes)
      else if (kind === 'rpc' && ['/api/whoami', '/api/poll'].includes(payload.path)) {
        const back = (data, error) => e.source && e.source.postMessage({ rci: 'rpc', nonce, reqId: payload.reqId, data, error }, GAME_ORIGIN);
        api(payload.path, payload.body || {}).then((d) => { if (payload.path === '/api/whoami' && d && d.role) { sessionStorage.rciRole = d.role; emit('link'); } back(d, null); }).catch((err) => back(null, err.message));
      }
      else if (kind === 'bag-flag') api('/api/flags', payload).catch((err) => log('Erro ao marcar item: ' + err.message));
      else if (kind === 'npc-prices') api('/api/npc', payload).then((r) => r.learned && log(`Preços de NPC aprendidos: ${r.learned} itens (total ${r.total}).`)).catch(() => {});
      else if (kind === 'error') { title('Sync falhou'); log('✖ ' + payload.message); }
      else if (kind === 'done') {
        summary = payload;
        post({ kind: 'sync-done', summary });
        queue.then(async () => { const st = getState && getState(); title(st?.plan?.watchMin > 0 ? 'Sync completo ✓ · vigia ligada (deixe esta aba aberta)' : 'Sync completo ✓'); emit('reload'); });
      }
    });
    if (resumed) { title('Vigia: aguardando o próximo ciclo'); log('Painel recarregado: continuo recebendo a vigia do jogo (se ela ainda estiver ligada lá).'); return; }
    title('Sincronizando…');
    const st = (getState && getState()) || (FRAME ? await api('/api/plan') : await api('/api/state'));
    if (boot) {
      const code = await (await fetch('/sync.js', { cache: 'no-store' })).text();
      window.opener.postMessage({ rci: 'code', nonce, code }, GAME_ORIGIN);
      log('Código atualizado enviado para a aba do jogo.');
    }
    // repeat "ready" briefly until the game answers (the code may still be starting)
    let heard = false;
    addEventListener('message', (e) => { if (e.origin === GAME_ORIGIN && e.data && e.data.nonce === nonce && e.data.rci === 'data') heard = true; });
    for (const ms of [0, 700, 1500, 3000, 6000]) setTimeout(() => { const g = GAME(); if (!heard && g && !g.closed) g.postMessage({ rci: 'ready', nonce, plan: st.plan }, GAME_ORIGIN); }, ms);
    log('Painel pronto, recebendo dados do jogo…');
    if (st.plan.watchMin > 0 && !FRAME) {
      // give the watch mode the last study as its starting picture of every runed listing
      try { const study = await api('/api/study/latest'); if (study.at) window.opener.postMessage({ rci: 'seed', nonce, study }, GAME_ORIGIN); } catch (e) {}
    }
  }

  window.RCIRelay = {
    GAME_ORIGIN, gameLink, sendCmd, start,
    // which account the game tab that opened this panel is ('main' | 'alt'); commands only reach that account
    linkRole: () => (gameLink() ? sessionStorage.rciRole || 'main' : null),
    active: () => !!nonce,
    pendingCount: () => pendingCmds.size,
    title: () => titleText,
    lines: () => buf.slice(),
    on: (type, fn) => bus.addEventListener(type, (e) => fn(e.detail)),
  };
})();
