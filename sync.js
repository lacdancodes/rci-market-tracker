// RCI Market Tracker - sync script. Runs inside the game tab (bookmark or console paste).
// It reuses the game's own session to read the market API, sends the results to the local
// dashboard window with postMessage, and never stores your login anywhere.
(async () => {
  const ORIGIN = '__RCI_ORIGIN__';
  const API = 'https://api.roclassicidle.com.br/';
  const VERSION = 40;
  const S = (window.__rci = window.__rci || { tpl: {}, auth: null });
  // A click on the bookmark always takes over: the dashboard has just switched to a new session id, so an older run's data
  // would be thrown away. The older run stops at its next background request (generation check in the request gate).
  S.running = true;
  S.version = VERSION;
  const myGen = (S.gen = (S.gen || 0) + 1);   // a newer run stops this one's watch loop

  // Started by the loader bookmark: the dashboard window is already open and the nonce already chosen.
  const nonce = (typeof __RCI_NONCE === 'string' && __RCI_NONCE) || Math.random().toString(36).slice(2) + Date.now().toString(36);
  const pop = (typeof __RCI_POP === 'object' && __RCI_POP) || window.open(ORIGIN + '/?sync=' + nonce, 'rci-tracker');
  /* Chrome slows timers in a hidden/minimized tab to about once a minute ("intensive throttling"): a 5 s wait became
     60 s, so the 1-hour watch took ~12 h. Timers inside a Web Worker are not throttled, so all waits go through one. */
  const sleep = (() => {
    try {
      if (!S.timerWorker) {
        const url = URL.createObjectURL(new Blob(['onmessage=e=>setTimeout(()=>postMessage(e.data.id),e.data.ms)'], { type: 'text/javascript' }));
        S.timerWorker = new Worker(url);
        S.timerCbs = new Map(); S.timerSeq = 0;
        S.timerWorker.onmessage = (e) => { const f = S.timerCbs.get(e.data); S.timerCbs.delete(e.data); f && f(); };
      }
      return (ms) => new Promise((r) => { const id = ++S.timerSeq; S.timerCbs.set(id, r); S.timerWorker.postMessage({ id, ms }); });
    } catch (e) { return (ms) => new Promise((r) => setTimeout(r, ms)); }
  })();

  /* ---------- overlay: a panel that minimizes to a small "island" at the top of the screen ----------
     Everything on it is read every second from the live state (request gate, loops, schedule), not from messages:
       ring  green  = idle; the ring fills up towards the next job and its centre shows the time left
             gold   = a job is running (spins; hover says which: sync / vigia / scanner / your command)
             violet = paused: the market session went idle, nothing is read until you play again (breathes)
             orange = the game's server asked us to slow down (429): waiting out the back-off
             red    = blocked (403) or an error you haven't seen yet (pulses; opening the panel clears it)
             blue   = short flash for news (deals, sales)
       dot   blinks on every request sent to the game, so the traffic is visible
     Hover the island for a one-line summary; click it for the panel (live tiles + log). */
  if (S.boxEl && S.boxEl.remove) S.boxEl.remove();
  document.getElementById('rci-style')?.remove();
  const css = document.createElement('style');
  css.id = 'rci-style';
  css.textContent = `
#rci-w{position:fixed;z-index:2147483647;top:10px;left:50%;transform:translateX(-50%);font:13px/1.4 system-ui,sans-serif;color:#e8e6e1}
#rci-w .p{width:460px;max-width:92vw;background:#14161bf2;border:1px solid #c9a24a;border-radius:12px;box-shadow:0 8px 30px #0008;padding:10px 12px}
#rci-w .h{display:flex;align-items:center;gap:8px}#rci-w .h b{color:#e7c46a;flex:1}
#rci-w .chip{font-size:11px;padding:1px 8px;border-radius:10px;border:1px solid currentColor;background:#ffffff0d}
#rci-w button.x{background:#2a2d35;color:#ddd;border:1px solid #444;border-radius:6px;padding:2px 8px;cursor:pointer}
#rci-w .g{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:8px}
#rci-w .c{background:#ffffff0a;border:1px solid #ffffff14;border-radius:8px;padding:6px 8px;min-width:0}
#rci-w .c .k{font-size:10px;text-transform:uppercase;letter-spacing:.05em;color:#9a978f}
#rci-w .c .v{font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#rci-w .c .s{font-size:11px;color:#aaa;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#rci-w .m{height:4px;border-radius:2px;background:#ffffff18;margin-top:4px;overflow:hidden}#rci-w .m i{display:block;height:100%;width:0;background:#3ecf6e;transition:width .5s,background .5s}
#rci-w .deal{margin-top:6px;font-size:12px;color:#8fc8ff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#rci-w .cfg{margin-top:8px;display:grid;grid-template-columns:1fr 1fr;gap:6px 10px;background:#ffffff08;border:1px solid #c9a24a55;border-radius:8px;padding:8px}
#rci-w .cfg[hidden]{display:none}
#rci-w .cfg label{display:flex;flex-direction:column;font-size:10px;text-transform:uppercase;letter-spacing:.04em;color:#9a978f;gap:2px}
#rci-w .cfg input,#rci-w .cfg select{background:#0d0f13;color:#e8e6e1;border:1px solid #444;border-radius:5px;padding:3px 6px;font:12px system-ui;width:100%;box-sizing:border-box}
#rci-w .cfg .full{grid-column:1/-1;font-size:11px;color:#aaa;text-transform:none;letter-spacing:0}
#rci-w .cfg .full b{color:#e7c46a}
#rci-w .l{margin-top:6px;max-height:120px;overflow:auto;white-space:pre-wrap;font-size:12px;color:#bbb}
#rci-w .n{display:none;align-items:center;gap:6px;height:34px;min-width:44px;max-width:44px;padding:0 4px;box-sizing:border-box;background:#000;border-radius:17px;box-shadow:0 4px 16px #0009;cursor:pointer;
  transition:max-width .4s cubic-bezier(.2,.9,.3,1.15),padding .4s;overflow:hidden;white-space:nowrap}
#rci-w.min .p{display:none}#rci-w.min .n{display:flex}
#rci-w .n.wide,#rci-w .n:hover{padding:0 14px 0 4px;max-width:460px}
#rci-w .ring{--c:#3ecf6e;--a:0deg;flex:0 0 26px;width:26px;height:26px;border-radius:50%;display:grid;place-items:center;
  background:conic-gradient(var(--c) var(--a),#ffffff22 0);transition:background .4s}
#rci-w .ring i{width:20px;height:20px;border-radius:50%;background:#000;display:grid;place-items:center;font:600 9px system-ui;color:var(--c);font-style:normal}
#rci-w .ring.busy{animation:rci-spin 1s linear infinite}
#rci-w .ring.flash{animation:rci-pop .6s ease 3}
#rci-w .ring.err{animation:rci-pulse 1.4s ease infinite}
#rci-w .ring.paused{animation:rci-breathe 2.4s ease-in-out infinite}
#rci-w .dot{flex:0 0 6px;width:6px;height:6px;border-radius:50%;background:#ffffff2a;transition:background .12s,box-shadow .12s}
#rci-w .dot.on{background:var(--c);box-shadow:0 0 8px var(--c)}
#rci-w .t{font-size:12px;color:#ddd;overflow:hidden;text-overflow:ellipsis;opacity:0;transition:opacity .25s}
#rci-w .n.wide .t,#rci-w .n:hover .t{opacity:1}
@keyframes rci-spin{to{transform:rotate(360deg)}}
@keyframes rci-pop{0%,100%{transform:scale(1)}50%{transform:scale(1.25);box-shadow:0 0 12px var(--c)}}
@keyframes rci-pulse{0%,100%{box-shadow:0 0 0 0 #ff5a5a88}50%{box-shadow:0 0 0 6px #ff5a5a00}}
@keyframes rci-breathe{0%,100%{opacity:1}50%{opacity:.4}}`;
  document.head.appendChild(css);
  const box = document.createElement('div');
  box.id = 'rci-w';
  const tile = (k, a, b, meter) => `<div class="c"><div class="k">${k}</div><div class="v" data-${a}></div>${meter ? '<div class="m"><i data-meter></i></div>' : ''}<div class="s" data-${b}></div></div>`;
  box.innerHTML = '<div class="p"><div class="h"><b>Market Tracker</b><span class="chip" data-chip></span><button class="x" data-cfgbtn title="mudar limites e regras daqui mesmo">⚙ Ajustes</button><button class="x" data-min title="vira uma bolinha no topo">Minimizar</button><button class="x" data-close>Fechar</button></div>'
    + '<div class="g">' + tile('Leituras ao jogo', 'req', 'reqs', true) + tile('Sessão do mercado', 'ses', 'sess') + tile('Scanner de ofertas', 'scan', 'scans') + tile('Vigia de vendas', 'watch', 'watchs') + '</div>'
    + '<div class="cfg" data-cfg hidden>'
    + '<label>Leituras ao jogo por hora<input type="number" min="30" max="400" step="10" data-k="netBudget"></label>'
    + '<label>Piloto automático<select data-k="mode"><option value="on">ligado</option><option value="dry">simulação</option><option value="off">desligado</option></select></label>'
    + '<label>Piloto roda a cada (min)<input type="number" min="20" max="240" step="5" data-k="everyMin"></label>'
    + '<label>Compras por dia<input type="number" min="0" max="30" step="1" data-k="maxBuysDay"></label>'
    + '<label>Gasto por dia (mil zeny)<input type="number" min="0" max="20000" step="100" data-k="maxSpendDay"></label>'
    + '<label>Mercado a partir de (mil, líquido)<input type="number" min="0" max="5000" step="10" data-k="listMin"></label>'
    + '<label>NPC abaixo de (mil, líquido)<input type="number" min="0" max="5000" step="10" data-k="npcMax"></label>'
    + '<div class="full" data-cfgnote></div></div>'
    + '<div class="deal" data-deal></div><div class="deal" data-auto style="color:#c9b8ff"></div><div class="l" data-l></div></div>'
    + '<div class="n" title="Market Tracker: clique para abrir"><div class="ring"><i></i></div><span class="dot"></span><span class="t"></span></div>';
  document.body.appendChild(box);
  S.boxEl = box;
  const $q = (s) => box.querySelector(s);
  const logEl = $q('[data-l]'), notch = $q('.n'), ring = $q('.ring'), ringTxt = ring.firstChild, notchTxt = $q('.t'), dot = $q('.dot');
  let cancelled = false;
  const ui = { fatal: false, wideUntil: 0, flashUntil: 0, lastReq: 0 };
  S.work = new Set();            // jobs running right now: sync, watch, scan, cmd
  S.watching = false;            // this run's watch starts after its sync
  S.sched = {};                  // next scheduled jobs: { scan: {from, to}, watch: {from, to} }
  const COLORS = { ok: '#3ecf6e', busy: '#e7c46a', event: '#5ab0ff', err: '#ff5a5a', paused: '#a98bff', wait: '#ff9f43', cap: '#ff9f43' };
  const LABEL = { ok: 'em espera', busy: 'trabalhando', paused: 'pausado', wait: 'devagar', err: 'erro', event: 'novidade', cap: 'limite da hora' };
  const WORK = { sync: 'sync inicial', watch: 'vigia', scan: 'scanner', cmd: 'comando seu', auto: 'piloto automático', bag: 'mochila', get: 'comandos', write: 'compras/anúncios' };
  const fmt = (s) => (s < 60 ? Math.round(s) + 's' : s < 3600 ? Math.round(s / 60) + ' min' : Math.floor(s / 3600) + 'h' + String(Math.round((s % 3600) / 60)).padStart(2, '0'));
  const ago = (t) => (t ? fmt(Math.max(0, (Date.now() - t) / 1000)) : '–');
  const inn = (t) => (t ? fmt(Math.max(0, (t - Date.now()) / 1000)) : '–');
  const state = () => {
    const N = S.net || {};
    if (N.blocked || ui.fatal) return 'err';
    if (N.backoffUntil > Date.now()) return 'wait';
    if (N.paused) return 'paused';
    if (Date.now() < ui.flashUntil) return 'event';
    // work is waiting because this hour's request budget is used up: it resumes at the top of the hour
    if (S.work.size && (N.used || 0) >= (Number(S.netBudget) || 150)) return 'cap';
    return S.work.size ? 'busy' : 'ok';
  };
  const nextJob = () => { let b = null; for (const [k, v] of Object.entries(S.sched)) if (v && v.to > Date.now() && (!b || v.to < b.to)) b = { k, ...v }; return b; };
  const summary = (st) => {
    const N = S.net || {}, nj = nextJob(), per = `${N.used || 0}/${Number(S.netBudget) || 150} leituras/h`;
    if (st === 'err') return N.blocked ? 'Parado: o servidor do jogo recusou (403)' : 'Erro: clique para ver';
    if (st === 'wait') return `Servidor pediu calma: retomo em ${inn(N.backoffUntil)}`;
    if (st === 'paused') return `Pausado: sessão do mercado ociosa${N.pausedSince ? ' há ' + ago(N.pausedSince) : ''} · volta sozinho quando você jogar`;
    if (st === 'cap') { const nh = (Math.floor(Date.now() / 36e5) + 1) * 36e5; return `Limite de ${Number(S.netBudget) || 150} leituras/h atingido: ${[...S.work].map((w) => WORK[w] || w).join(' + ')} continua às ${new Date(nh).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })} (em ${inn(nh)})`; }
    if (st === 'busy') return `Trabalhando: ${[...S.work].map((w) => WORK[w] || w).join(' + ')} · ${per}`;
    return `Tudo ok · ${nj ? ({ scan: 'scanner', auto: 'piloto', watch: 'vigia' }[nj.k] || nj.k) + ' em ' + inn(nj.to) : 'nada agendado'} · ${per}`;
  };
  function render() {
    if (!box.isConnected) return clearInterval(timer);
    const st = state(), c = COLORS[st], N = S.net || {}, now = Date.now();
    box.style.setProperty('--c', c);
    ring.style.setProperty('--c', c); dot.style.setProperty('--c', c);
    ring.classList.toggle('busy', st === 'busy'); ring.classList.toggle('err', st === 'err'); ring.classList.toggle('paused', st === 'paused' || st === 'wait');
    const nh = (Math.floor(now / 36e5) + 1) * 36e5;
    const nj = st === 'cap' ? { from: nh - 36e5, to: nh } : nextJob();
    if ((st === 'ok' || st === 'cap') && nj) {
      const span = Math.max(1, nj.to - nj.from), l = Math.max(0, nj.to - now);
      ring.style.setProperty('--a', (360 * (1 - l / span)).toFixed(1) + 'deg');
      ringTxt.textContent = l < 60000 ? Math.ceil(l / 1000) + 's' : l < 36e5 ? Math.ceil(l / 60000) + 'm' : Math.floor(l / 36e5) + 'h';
    } else {
      ring.style.setProperty('--a', st === 'busy' ? '100deg' : '360deg');
      ringTxt.textContent = { err: '!', paused: 'II', wait: '…', busy: '', event: '★' }[st] ?? '✓';
    }
    // traffic heartbeat: the dot lights up for each request that went to the game
    if ((N.lastReqAt || 0) !== ui.lastReq) { ui.lastReq = N.lastReqAt; dot.classList.add('on'); setTimeout(() => dot.classList.remove('on'), 300); }
    if (ui.wideUntil && now > ui.wideUntil) { notch.classList.remove('wide'); ui.wideUntil = 0; }
    if (!ui.wideUntil) notchTxt.textContent = summary(st);
    notch.title = summary(st) + ' (clique para abrir)';
    if (box.classList.contains('min')) return;
    const chip = $q('[data-chip]'); chip.textContent = LABEL[st]; chip.style.color = c;
    const bud = Number(S.netBudget) || 150, used = N.used || 0, meter = $q('[data-meter]');
    $q('[data-req]').textContent = `${used} nesta hora · ${N.dayCount || 0} hoje`;
    meter.style.width = Math.min(100, (used / bud) * 100) + '%'; meter.style.background = used / bud > 0.85 ? COLORS.wait : COLORS.ok;
    $q('[data-reqs]').textContent = `limite ${bud}/h · ` + (Object.entries(N.counts || {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${WORK[k] || k} ${v}`).join(' · ') || 'nenhuma ainda');
    $q('[data-ses]').textContent = N.blocked ? 'bloqueada (403)' : N.backoffUntil > now ? 'esperando (429)' : N.paused ? 'ociosa · leituras pausadas' : 'ativa';
    $q('[data-sess]').textContent = N.paused ? 'volta sozinha quando o jogo usar o mercado' : N.lastGameOk ? `o jogo usou o mercado há ${ago(N.lastGameOk)}` : `última leitura há ${ago(N.last)}`;
    const sl = S.scanLast, sn = S.sched.scan;
    $q('[data-scan]').textContent = S.work.has('scan') ? 'lendo agora…' : sn && sn.to > now ? `próximo em ${inn(sn.to)}` : S.scanOn === false ? 'desligado' : 'aguardando o sync';
    $q('[data-scans]').textContent = sl && sl.fresh != null ? `há ${ago(sl.at)}: ${sl.fresh} novos, ${sl.gear + sl.fung} abertos, ${sl.deals} oferta(s)` : 'ainda não rodou';
    const wl = S.watchLast, wn = S.sched.watch;
    $q('[data-watch]').textContent = S.work.has('watch') ? 'lendo agora…' : wn && wn.to > now ? `próxima em ${inn(wn.to)}` : S.watching ? 'aguardando' : 'começa depois do sync';
    $q('[data-watchs]').textContent = wl ? `há ${ago(wl.at)}: ${wl.sales} venda(s), ${wl.matched} com runas` : 'ainda não rodou';
    const an = S.sched.auto;
    $q('[data-auto]').textContent = !S.autoOn ? '🤖 Piloto automático desligado (ligue no painel › Comprar)' : `🤖 Piloto ${S.autoDry ? '(simulação) ' : ''}${S.work.has('auto') ? 'trabalhando agora…' : an && an.to > now ? 'próximo em ' + inn(an.to) : 'aguardando'}${S.autoLast ? ' · ' + S.autoLast.text.replace(/^Piloto[^:]*: /, '') + ' (há ' + ago(S.autoLast.at) + ')' : ''}`;
    $q('[data-deal]').textContent = S.lastDeal ? `💰 ${S.lastDeal.text} · há ${ago(S.lastDeal.at)}` : '';
  }
  const timer = setInterval(render, 1000);
  const setState = (st) => { if (st === 'err') ui.fatal = true; render(); };   // older callers; colours now come from the live state
  // opening the panel counts as "seen": a red island goes back to its live colour
  const setMin = (m) => { box.classList.toggle('min', m); try { localStorage.rciMin = m ? '1' : ''; } catch (e) {} if (!m) ui.fatal = false; render(); };
  function peek(text, st) {
    // slide the message out for a few seconds; events flash the ring blue
    notchTxt.textContent = text; notch.classList.add('wide');
    ui.wideUntil = Date.now() + (st === 'err' ? 9000 : 6000);
    if (st === 'event') ui.flashUntil = Date.now() + 2500;
    ring.classList.remove('flash'); void ring.offsetWidth; ring.classList.add('flash');
    render();
  }
  // ⚙ Ajustes: each change goes game -> dashboard -> server (validated, saved) -> back here as the new plan (S.applyCfg)
  const cfgBox = $q('[data-cfg]'), cfgNote = $q('[data-cfgnote]');
  $q('[data-cfgbtn]').onclick = () => { cfgBox.hidden = !cfgBox.hidden; S.fillCfg && S.fillCfg(); };
  // the game listens to the keyboard (hotkeys): typing here must not reach it
  for (const ty of ['keydown', 'keyup', 'keypress']) cfgBox.addEventListener(ty, (e) => e.stopPropagation());
  S.fillCfg = () => {
    const p = S.planNow || {}, a = p.auto || {}, b = p.bag || {};
    const v = { netBudget: S.netBudget || p.netBudget || 150, mode: !a.on ? 'off' : a.dry ? 'dry' : 'on', everyMin: a.everyMin, maxBuysDay: a.maxBuysDay,
      maxSpendDay: a.maxSpendDay != null ? Math.round(a.maxSpendDay / 1000) : '', listMin: b.listMin != null ? Math.round(b.listMin / 1000) : '', npcMax: b.npcMax != null ? Math.round(b.npcMax / 1000) : '' };
    for (const el of cfgBox.querySelectorAll('[data-k]')) if (document.activeElement !== el) el.value = v[el.dataset.k] ?? '';
    cfgNote.innerHTML = S.planNow ? `Mochila: <b>mercado</b> se render ≥ ${v.listMin}k · <b>talvez</b> entre ${v.npcMax}k e ${v.listMin}k · <b>NPC</b> abaixo de ${v.npcMax}k. Mais leituras/h = tudo mais rápido, mas mais tráfego ao servidor do jogo.` : 'Os ajustes aparecem depois que o painel responder.';
  };
  cfgBox.addEventListener('change', (e) => {
    const el = e.target.closest('[data-k]'); if (!el || !S.sendCfg) return;
    const k = el.dataset.k, n = Number(el.value), patch = {};
    if (k === 'netBudget') patch.netBudget = n;
    else if (k === 'mode') patch.auto = { on: el.value !== 'off', dry: el.value === 'dry' };
    else if (k === 'everyMin' || k === 'maxBuysDay') patch.auto = { [k]: n };
    else if (k === 'maxSpendDay') patch.auto = { maxSpendDay: n * 1000 };
    else patch.bag = { [k]: n * 1000 };
    cfgNote.textContent = 'Salvando…';
    S.sendCfg(patch);
  });
  $q('[data-min]').onclick = () => setMin(true);
  notch.onclick = () => setMin(false);
  $q('[data-close]').onclick = () => { cancelled = true; S.scanStop && S.scanStop(); S.bagStop && S.bagStop(); clearInterval(timer); box.remove(); };
  try { if (localStorage.rciMin) box.classList.add('min'); } catch (e) {}
  const kindOf = (t) => (/^Erro|erro em|parou|bloqueou/i.test(t) ? 'err' : /venderam|✔|Pronto|Vigia ligada|💰/.test(t) ? 'event' : 'info');
  const say = (t, kind) => {
    logEl.textContent += (logEl.textContent ? '\n' : '') + new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) + '  ' + t;
    if (logEl.textContent.length > 6000) logEl.textContent = logEl.textContent.slice(-4000);
    logEl.scrollTop = 1e9;
    const k = kind || kindOf(t);
    if (k === 'err') { ui.fatal = true; peek(t, 'err'); }
    else if (k === 'event' && !/: 0 itens venderam/.test(t)) peek(t, 'event');   // quiet watch cycles don't flash
    render();
  };
  S.say = say;
  S.ui = { setState, peek, next: (ms) => { S.sched.watch = { from: Date.now(), to: Date.now() + ms }; render(); } };
  const check = () => { if (cancelled) throw new Error('cancelado'); };

  /* ---------- talk to the dashboard window ---------- */
  /* Where the data goes: an invisible copy of the dashboard's relay INSIDE this tab once it answers (it can't be closed
     or frozen by the browser on its own), else the dashboard window. (2026-12-05: conta 2's dashboard tab was closed or
     frozen in the background and every request timed out.) Commands from the dashboard still come and go through it. */
  S.frameWin = null;
  const target = () => (S.frameWin && !S.frameWin.closed ? S.frameWin : pop);
  const linkGone = () => { const t = target(); return !t || t.closed; };
  const send = (kind, payload) => { const t = target(); return t && !t.closed && t.postMessage({ rci: 'data', nonce, kind, payload }, ORIGIN); };
  // request/answer through the dashboard window (whoami, poll); null when it does not answer in 30 s
  let rpcSeq = 0;
  const rpc = (path, body) => new Promise((resolve) => {
    const reqId = 'r' + (++rpcSeq);
    const t = setTimeout(() => { removeEventListener('message', on); resolve(null); }, 30000);
    function on(ev) {
      if (ev.origin !== ORIGIN || !ev.data || ev.data.rci !== 'rpc' || ev.data.nonce !== nonce || ev.data.reqId !== reqId) return;
      clearTimeout(t); removeEventListener('message', on); resolve(ev.data.data || null);
    }
    addEventListener('message', on);
    send('rpc', { reqId, path, body });
  });
  const status = (text) => { say(text); send('status', { text }); };

  S.work.add('sync');
  try {
    if (!pop) throw new Error('O navegador bloqueou a janela do painel. Permita pop-ups para este site e clique de novo.');

    /* ---------- find the game frame and watch its API calls ---------- */
    const wins = [window];
    for (let i = 0; i < window.frames.length; i++) { try { if (window.frames[i].document) wins.push(window.frames[i]); } catch (e) {} }
    const gw = wins.find((w) => w.document.getElementById('MercadoIdle')) || wins.find((w) => /quadro/.test(w.location.pathname)) || window;
    const rawFetch = S.rawFetch || window.fetch.bind(window);
    S.rawFetch = rawFetch;

    /* ---------- ONE gate for every game-API call (sync, watch, scanner, bag advisor, executor) ----------
       The game's server must not see a bot: one request at a time with random human-like gaps, an hourly budget for
       background reads, and one error policy. 401 (idle session) PAUSES background reads until the game itself makes a
       successful call again (the player is back): no automatic re-login. 403 stops everything. 429 backs off for all.
       Lanes: 'cmd' = something the player clicked (fast, no budget); 'bg' = everything else. */
    const NET = (S.net && S.net.v === 15) ? S.net : (S.net = { v: 15, chain: Promise.resolve(), last: 0, hour: 0, used: 0, paused: false, blocked: false, backoffUntil: 0, n429: 0, counts: {}, day: '', dayCount: 0 });
    const rnd = (a, b) => a + Math.random() * (b - a);
    async function net(url, init, lane, tag) {
      lane = lane || 'bg';
      // wait OUTSIDE the queue (pause, back-off, budget), so a paused background read never blocks a command
      for (;;) {
        if (NET.blocked) throw new Error('Leituras paradas: o servidor do jogo respondeu 403.');
        if (lane === 'bg' && S.gen !== myGen) throw new Error('cancelado');
        const now = Date.now();
        if (NET.backoffUntil > now) { await sleep(Math.min(30000, NET.backoffUntil - now)); continue; }
        if (lane === 'bg' && NET.paused) { await sleep(20000); continue; }
        const hr = Math.floor(now / 36e5); if (hr !== NET.hour) { NET.hour = hr; NET.used = 0; }
        if (lane === 'bg' && NET.used >= (Number(S.netBudget) || 150)) { await sleep(60000); continue; }
        break;
      }
      if (lane === 'bg') { NET.used++; if (Math.random() < 0.04) await sleep(rnd(15000, 45000)); }   // now and then a longer pause
      const go = async () => {
        const w = NET.last + (lane === 'cmd' ? rnd(400, 900) : rnd(1200, 3000)) - Date.now(); if (w > 0) await sleep(w);
        let r;
        NET.lastReqAt = Date.now();   // the island's traffic dot blinks on this
        try { r = await rawFetch(String(url), init || {}); } finally { NET.last = Date.now(); }
        const d = new Date().toISOString().slice(0, 10); if (d !== NET.day) { NET.day = d; NET.dayCount = 0; } NET.dayCount++;
        NET.counts[tag || lane] = (NET.counts[tag || lane] || 0) + 1;
        if (r.status === 401) { if (!NET.paused) NET.pausedSince = Date.now(); NET.paused = true; }
        else if (r.status === 403) NET.blocked = true;
        else if (r.status === 429) { NET.n429++; const ra = Number(r.headers.get('Retry-After')) || 0; NET.backoffUntil = Date.now() + Math.min(30 * 60000, ra ? ra * 1000 : 60000 * 2 ** (NET.n429 - 1)); }
        else if (r.ok) { NET.n429 = 0; NET.paused = false; NET.pausedSince = 0; }
        return r;
      };
      const p = NET.chain.then(go, go);
      NET.chain = p.catch(() => {});
      return p;
    }
    S.netStats = () => ({ hour: NET.used, today: NET.dayCount, paused: NET.paused, blocked: NET.blocked, backoffUntil: NET.backoffUntil, counts: NET.counts });

    const grabAuth = (input, init) => {
      let h = init && init.headers;
      if (!h && input && typeof input === 'object' && input.headers) h = input.headers;
      if (!h) return null;
      if (typeof h.get === 'function') return h.get('Authorization');
      if (Array.isArray(h)) { const p = h.find((x) => /^authorization$/i.test(x[0])); return p ? p[1] : null; }
      for (const k of Object.keys(h)) if (/^authorization$/i.test(k)) return h[k];
      return null;
    };
    const hook = (w) => {
      if (w.__rciHooked) return;
      w.__rciHooked = true;
      const f = w.fetch;
      w.fetch = async function (input, init) {
        const url = String((input && input.url) || input);
        const isApi = url.startsWith(API);
        if (isApi) { try { const a = grabAuth(input, init); if (a) S.auth = a; } catch (e) {} }
        const res = await f.apply(this, arguments);
        if (isApi && res.ok) {
          try {
            const p = new URL(url).pathname;
            if (/\/rmt\/mercado\/agrupado$/.test(p)) S.tpl.list = url;
            else if (/\/rmt\/mercado\/item\/\d+\/variacao$/.test(p)) S.tpl.detail = url;
            else if (/\/minhas\/historico$/.test(p)) S.tpl.hist = url;
            else if (/\/rmt\//.test(p) && new URL(url).searchParams.has('status')) {
              res.clone().json().then((j) => { if (j && j.contagem && Array.isArray(j.itens)) S.tpl.mine = url; }).catch(() => {});
            }
          } catch (e) {}
        }
        return res;
      };
    };
    wins.forEach(hook);
    // a successful call made by the GAME itself = the player is active and the session is alive: resume paused reads
    for (const w of wins) {
      if (w.__rciHook15) continue;
      w.__rciHook15 = true;
      const f0 = w.fetch;
      w.fetch = async function (input) {
        const res = await f0.apply(this, arguments);
        try { if (res.ok && String((input && input.url) || input).startsWith(API) && S.net) { S.net.paused = false; S.net.pausedSince = 0; S.net.lastGameOk = Date.now(); } } catch (e) {}
        return res;
      };
    }

    /* ---------- game windows: open Mercado / Correio by itself, close only what it opened ---------- */
    const WIN = {
      mercado: { host: 'MercadoIdle', open: '.mc-window.is-open', close: '.mc-close' },
      correio: { host: 'CorreioIdle', open: '.co-window.is-open', close: '.co-close' },
    };
    S.autoOpened = S.autoOpened || {};
    const winRoot = (k) => gw.document.getElementById(WIN[k].host)?.shadowRoot;
    const isOpen = (k) => !!(winRoot(k) && winRoot(k).querySelector(WIN[k].open));
    // "Enquanto você esteve fora" (and similar welcome-back popups) block the game's menus: press Continuar
    const dismissAway = () => {
      for (const id of ['AusenciaIdle', 'BoasVindasIdle']) {
        const sr = gw.document.getElementById(id)?.shadowRoot;
        const b = sr && [...sr.querySelectorAll('button')].find((x) => x.offsetParent && /^(Continuar|OK|Fechar)$/i.test((x.innerText || '').trim()));
        if (b) b.click();
      }
    };
    async function openWin(k) {
      if (isOpen(k)) return true;
      dismissAway(); await sleep(300);
      const top = gw.document.getElementById('TopMenuIdle')?.shadowRoot;
      const btn = top && top.querySelector(`button[data-action="${k}"]`);
      if (!btn) return false;
      btn.click();
      for (let i = 0; i < 40 && !isOpen(k); i++) await sleep(250);
      if (isOpen(k)) { S.autoOpened[k] = true; return true; }
      return false;
    }
    function closeWin(k) {
      if (!S.autoOpened[k]) return;           // the player opened it: leave it alone
      S.autoOpened[k] = false;
      const b = winRoot(k) && winRoot(k).querySelector(WIN[k].close);
      if (b && isOpen(k)) b.click();
    }
    // session lost (401) or never read: open the Mercado, wait for the game's own call to carry the token, close it
    // Only for commands the player clicked (never for background reads): one attempt at a time, the token is kept,
    // and a Mercado the player has open is left alone. Success = the game's own call went through (hook above).
    async function refreshSession() {
      if (S.refreshing) return S.refreshing;
      S.refreshing = (async () => {
        const was = isOpen('mercado');
        if (!was) await openWin('mercado');
        for (let i = 0; i < 60 && (NET.paused || !S.auth); i++) await sleep(250);
        if (!was) closeWin('mercado');
        return !NET.paused && !!S.auth;
      })();
      try { return await S.refreshing; } finally { S.refreshing = null; }
    }
    /* Conta 2 is a character nobody plays, so its market session goes idle and never comes back on its own: there (only)
       the tab reopens it by opening and closing the Mercado window, at most every 5 min, and never while you are using
       that tab (no click or key in it for 2 min). Main keeps the old rule: it waits for you. (2026-12-04, user: "let it") */
    try { if (!S.actWired) { S.actWired = true; for (const ev of ['pointerdown', 'keydown', 'wheel']) gw.document.addEventListener(ev, (e) => { if (e.isTrusted) S.userActAt = Date.now(); }, true); } } catch (e) {}
    async function wakeAlt() {
      if (S.role !== 'alt' || !(NET.paused || !S.auth)) return;
      if (Date.now() - (S.wakeAt || 0) < 5 * 60000 || Date.now() - (S.userActAt || 0) < 2 * 60000) return;
      S.wakeAt = Date.now();
      say('Conta 2: sessão do mercado ociosa, reabrindo o Mercado por um instante…', 'info');
      const ok = await refreshSession().catch(() => false);
      say(ok ? 'Conta 2: sessão do mercado de volta ✓' : 'Conta 2: não consegui reabrir a sessão (tento de novo em 5 min)', 'info');
    }

    /* ---------- wait for the dashboard to hand over the plan ---------- */
    status('Abrindo o painel…');
    const plan = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('O painel não respondeu. O servidor local está rodando? (Start-MarketTracker.bat)')), 20000);
      window.addEventListener('message', function on(e) {
        if (e.origin !== ORIGIN || !e.data || e.data.rci !== 'ready' || e.data.nonce !== nonce) return;
        clearTimeout(t); window.removeEventListener('message', on); resolve(e.data.plan || {});
      });
    });
    // the invisible relay inside this tab (see send()); if the browser blocks it, everything keeps using the window
    try {
      const old = document.getElementById('rci-relay-frame'); if (old) old.remove();
      const f = document.createElement('iframe');
      f.id = 'rci-relay-frame'; f.style.cssText = 'position:fixed;width:1px;height:1px;left:-10px;top:-10px;border:0;opacity:0;pointer-events:none';
      f.src = ORIGIN + '/relay.html?sync=' + nonce + '&frame=1';
      window.addEventListener('message', function onFrame(e) {
        if (e.origin !== ORIGIN || !e.data || e.data.rci !== 'ready' || e.data.nonce !== nonce || e.source !== f.contentWindow) return;
        window.removeEventListener('message', onFrame);
        if (S.gen === myGen) { S.frameWin = f.contentWindow; say('Ligação interna com o tracker ativa ✓ (a aba do painel pode ficar em segundo plano)', 'info'); }
      });
      document.body.appendChild(f);
    } catch (e) {}
    const delay = Math.max(150, plan.delayMs || 350);
    S.planNow = plan; S.netBudget = Number(plan.netBudget) || 150; S.fillCfg && S.fillCfg();
    S.sendCfg = (patch) => send('island-cfg', patch);
    // the server's answer to an island change: apply it live (no reload, no extra reads)
    window.addEventListener('message', function onCfg(e) {
      if (S.gen !== myGen) return window.removeEventListener('message', onCfg);
      if (e.origin !== ORIGIN || !e.data || e.data.rci !== 'cfg' || e.data.nonce !== nonce || !e.data.plan) return;
      const np = e.data.plan, oa = JSON.stringify(S.planNow.auto || {}), ob = JSON.stringify(S.planNow.bag || {});
      S.planNow = np; S.netBudget = Number(np.netBudget) || 150;
      if (JSON.stringify(np.bag || {}) !== ob) S.bagCfgAt = Date.now();          // the bag badges ask the server again
      if (JSON.stringify(np.auto || {}) !== oa && S.startAuto) S.startAuto(np.auto || {});
      S.fillCfg && S.fillCfg(); say('Ajustes salvos ✓', 'info');
    });
    // the dashboard may send the last rune study: the watch mode's "before" picture of every runed listing
    S.study = S.study || new Map();
    window.addEventListener('message', function seed(e) {
      if (e.origin !== ORIGIN || !e.data || e.data.rci !== 'seed' || e.data.nonce !== nonce) return;
      window.removeEventListener('message', seed);
      for (const [id, list] of Object.entries(e.data.study.items || {})) if (!S.study.has(Number(id))) S.study.set(Number(id), new Map(list.map((x) => [x.id, x])));
    });

    /* ---------- repricing executor: acts ONLY on commands from the dashboard (each one clicked by the player) ----------
       Steps for one listing: cancel -> item comes back by mail -> collect that mail -> list again at the new price.
       dryRun = read only: checks everything and reports the exact request it would send, without sending it. */
    // key: pass the same Idempotency-Key when retrying the same logical write (a retried buy can't buy twice)
    const writeApi = async (path, body, key) => {
      const r = await net(API + path.replace(/^\//, ''), { method: 'POST', headers: { Authorization: S.auth, 'Content-Type': 'application/json', 'Idempotency-Key': key || crypto.randomUUID() }, body: JSON.stringify(body) }, 'cmd', 'write');
      let j = null; try { j = await r.json(); } catch (e) {}
      if (!r.ok || (j && j.ok === false)) throw new Error('HTTP ' + r.status + ' ' + ((j && (j.erro || j.mensagem || j.message)) || ''));
      return j;
    };
    const getApi = async (path, lane) => { const r = await net(API + path.replace(/^\//, ''), { headers: { Authorization: S.auth } }, lane || (S.cmdBusy ? 'cmd' : 'bg'), lane === 'bg' ? 'bag' : 'get'); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); };
    const runeTexts = (o) => (o || []).map((x) => x.texto).sort().join('|');
    const cardIds = (c) => JSON.stringify((c || []).filter(Boolean));
    const correio = () => gw.document.getElementById('CorreioIdle')?.shadowRoot;
    /* Grouped mails (e.g. "Marketplace (31)") are not on the page until their group is expanded: the click must hit the
       group's own button (button.co-grupo-cabeca); the game then redraws the list, so re-query after each click. */
    async function expandMailGroups(cr) {
      for (let pass = 0; pass < 6; pass++) {
        const closed = [...cr.querySelectorAll('li.co-grupo:not(.is-aberto)')];
        if (!closed.length) return;
        const btn = closed[0].querySelector('button.co-grupo-cabeca, [data-acao="grupo"]');
        if (!btn) return;
        btn.click();
        for (let k = 0; k < 10; k++) { await sleep(100); if (!closed[0].isConnected || closed[0].classList.contains('is-aberto')) break; }
      }
    }
    async function openCorreio() {
      let cr = correio();
      if (cr && cr.querySelector('.co-window.is-open')) return cr;
      // the game's own top-menu button (<button data-action="correio">); remembered so it gets closed afterwards
      await openWin('correio');
      // the window is created on first open and then asks the server for the mailbox ("Carregando…"): wait for it
      for (let k = 0; k < 40; k++) {
        await sleep(250);
        cr = correio();
        const vazio = cr && cr.querySelector('.co-vazio-titulo');
        const loading = vazio && vazio.offsetParent && /Carregando/.test(vazio.innerText || '');
        if (cr && cr.querySelector('.co-window.is-open') && !loading && cr.querySelector('.co-contagem')) break;
      }
      if (!cr || !cr.querySelector('.co-window.is-open')) throw new Error('Abra a janela do Correio no jogo e tente de novo.');
      return cr;
    }
    async function collectCancelled(nome, dryRun, titleRe = /Anúncio cancelado/) {
      const cr = await openCorreio();
      const upd = [...cr.querySelectorAll('button')].find((b) => /Atualizar/.test(b.innerText));
      if (upd && !dryRun) {
        upd.click();
        for (let k = 0; k < 30; k++) { await sleep(250); const v = cr.querySelector('.co-vazio-titulo'); if (k >= 3 && !(v && v.offsetParent && /Carregando/.test(v.innerText || ''))) break; }
      }
      await expandMailGroups(cr);
      // newest first (the list shows the newest at the top); only messages that still hold an item
      const lis = [...cr.querySelectorAll('li.co-item')].filter((li) => titleRe.test(li.innerText))
        .sort((x, y) => (y.classList.contains('is-nao-lida') ? 1 : 0) - (x.classList.contains('is-nao-lida') ? 1 : 0));
      let prevBody = null;
      for (const li of lis) {
        li.click();
        let body = '';
        for (let k = 0; k < 25; k++) { await sleep(120); body = (cr.querySelector('.co-msg-corpo') || {}).innerText || ''; if (body && !/Carregando/.test(body) && body !== prevBody) break; }
        prevBody = body;
        if (!body.includes(nome)) continue;
        const usable = (b) => b && !b.disabled && b.offsetParent && !/coletad/i.test(b.innerText || '');
        // the attachment arrives from the game server shortly after the mail opens: wait for it (min 1 s, max 5 s)
        let btn = null;
        for (let k = 0; k < 12; k++) { await sleep(200); btn = cr.querySelector('.co-btn-itens'); if (k >= 4 && usable(btn)) break; }
        if (!usable(btn)) continue;                       // already collected: look for another one
        if (dryRun) return { found: true, collected: false, note: 'coletaria o item desta mensagem' };
        btn.click();
        // the game asks the server; wait until the button changes (collected) or a confirm button shows up
        for (let k = 0; k < 40; k++) {
          await sleep(150);
          const ok = [...cr.querySelectorAll('button')].find((b) => b.offsetParent && /^(Confirmar|Sim|OK|Coletar)$/i.test((b.innerText || '').trim()) && b !== btn && /confirma/i.test(b.className || ''));
          if (ok) { ok.click(); await sleep(400); }
          const b2 = cr.querySelector('.co-btn-itens');
          if (!usable(b2)) return { found: true, collected: true };
        }
        return { found: true, collected: false, note: 'cliquei em "Coletar itens" mas o jogo não confirmou: colete na mão e clique executar de novo' };
      }
      return { found: false, collected: false, note: 'nenhuma mensagem com este item para coletar' };
    }
    async function findInInventory(x, personagemId) {
      const el = await getApi('/rmt/elegiveis?personagemId=' + personagemId);
      const want = runeTexts(x.opcoes), wc = cardIds(x.cartas);
      return (el.itens || []).find((e) => e.item && e.item.itemId === x.itemId && (e.item.refino || 0) === (x.refino || 0) && runeTexts(e.item.opcoes) === want && cardIds(e.item.cartas) === wc && e.podeListar !== false) || null;
    }
    /* Inventory nudge: the market re-reads the character inventory whenever something gets listed. When a collected
       item is still invisible, list 1 unit from the largest plain consumable/material stack (keeps the rest) at a price
       nobody pays. The dashboard cancels it after the game's 1-hour lock and collects it back. */
    const NUDGE_PRICES = [9999999, 999999];
    async function nudgeInventory(me, avoidItemId) {
      const el = await getApi('/rmt/elegiveis?personagemId=' + me.id);
      const cands = (el.itens || []).filter((e) => e.podeListar !== false && e.origem === 'inventario' && e.item && e.item.itemId !== avoidItemId
        && (e.item.quantidade || 1) >= 2 && ['consumiveis', 'materiais'].includes(e.item.categoria) && !(e.item.opcoes || []).length && !(e.item.cartas || []).some(Boolean))
        // biggest stack first: one unit from a large pile of a common item (e.g. Erva Verde ×852) is the cheapest to borrow
        .sort((x, y) => (y.item.quantidade || 1) - (x.item.quantidade || 1));
      const c = cands[0];
      if (!c) return { error: 'nenhum consumível/material empilhado (2+) para usar' };
      let lastErr = null;
      for (const price of NUDGE_PRICES) {
        try {
          const res = await writeApi('/rmt/listagens', { personagemId: me.id, origem: c.origem, posicao: c.posicao, identidade: c.identidade, quantidade: 1, precoMinor: Math.max(price, c.precoMinimoPorUnidadeMinor || 0), moeda: 'ZENY' });
          const l = (res && (res.listagem || res.anuncio)) || {};
          return { id: l.id || res.id, nome: c.item.nome, itemId: c.item.itemId, price, unlockAt: l.travadaAte || Date.now() + 3600e3 };
        } catch (e) { lastErr = e.message; }
      }
      return { error: lastErr };
    }
    async function readMine() {
      const listings = [];
      for (const st of ['ATIVA', 'VENDIDA', 'CANCELADA']) {
        const j = await getApi('/rmt/minhas/listagens?status=' + st);
        for (const x of j.itens || []) { const it = x.item || {}; listings.push({ id: x.id, status: x.status || st, moeda: x.moeda, precoMinor: x.precoMinor, liquidoMinor: x.liquidoVendedorMinor, taxaBps: x.taxaBps, criadaEm: x.criadaEm, travadaAte: x.travadaAte, itemId: it.itemId, nome: it.nome, quantidade: it.quantidade || 1, refino: it.refino || 0, cartas: it.cartas, slots: it.slots, opcoes: it.opcoes, categoria: it.categoria, tipo: it.tipo, raridade: it.raridade, icone: it.icone }); }
      }
      const hist = await getApi('/rmt/minhas/historico');
      return { at: Date.now(), listings, events: hist.eventos || [], complete: true };
    }
    async function execCommand(c0) {
      let c = c0;
      const a = c.args || {}, dry = !!a.dryRun, steps = [];
      if (c.cmd === 'mine') return { mine: await readMine() };
      if (c.cmd === 'peek') {
        const out = {};
        for (const id of (a.itemIds || []).slice(0, 25)) {
          try { const sum = await getApi('/rmt/mercado/item/' + id + '?moeda=ZENY'); out[id] = (sum.especiais || []).filter((x) => !x.minha).map((x) => ({ id: x.id, precoMinor: x.precoMinor, qtd: (x.item && x.item.quantidade) || 1, refino: (x.item && x.item.refino) || 0, opcoes: x.item && x.item.opcoes, cartas: x.item && x.item.cartas, criadaEm: x.criadaEm, status: x.status })); } catch (e) {}
          await sleep(250);
        }
        return { live: out };
      }
      if (c.cmd !== 'peek' && (!a.itemId || !a.nome)) throw new Error('Linha da fila sem dados do item: tire da fila e adicione de novo.');
      const eu = await getApi('/rmt/eu');
      if (!eu.podeOperar) throw new Error('O mercado não permite operar agora' + (eu.motivoBloqueio ? ': ' + JSON.stringify(eu.motivoBloqueio) : ''));
      const me = (eu.personagens || []).find((p) => p.noJogo);
      if (!me) throw new Error('Nenhum personagem no jogo agora.');
      if (me.correioCheio) throw new Error('Seu correio está cheio: libere espaço antes.');
      // 0. buy (trading lab): only single pieces, only at the price the player approved
      if (c.cmd === 'buy' && a.bought) {
        // a retry after the purchase already went through (e.g. the session dropped later): don't buy again, go on
        steps.push({ step: 'comprar', ok: true, preco: a.expectPrice, at: a.boughtAt, resumed: true });
        a.mailKind = 'compra';
      } else if (c.cmd === 'buy') {
        if (!(a.expectPrice > 0) || !(a.precoMinor > 0)) throw new Error('Compra sem preço definido.');
        const sum = await getApi('/rmt/mercado/item/' + a.itemId + '?moeda=ZENY');
        const l = (sum.especiais || []).concat(sum.anuncios || []).find((x) => x.id === a.listingId);
        if (!l || (l.status && l.status !== 'ATIVA')) throw new Error('Este anúncio não está mais à venda (outro jogador levou?). Nada foi comprado.');
        if (l.minha) throw new Error('Este anúncio é seu.');
        if ((l.item && l.item.quantidade || 1) !== 1) throw new Error('O laboratório só compra peças únicas (quantidade 1).');
        if (l.precoMinor !== a.expectPrice) throw new Error('O preço mudou (' + l.precoMinor + ' em vez de ' + a.expectPrice + '). Nada foi comprado.');
        if ((me.zeny || 0) < l.precoMinor) throw new Error('Zeny insuficiente no personagem.');
        // body fields from the game's own purchase call; the game refuses (409 preco-mudou) if the price differs
        const bbody = { personagemDestinoId: me.id, precoEsperadoMinor: l.precoMinor, quantidade: 1 };
        if (dry) { steps.push({ step: 'comprar', would: { method: 'POST', path: '/rmt/listagens/' + a.listingId + '/comprar', body: bbody } }); }
        else {
          a.buyKey = a.buyKey || crypto.randomUUID();
          await writeApi('/rmt/listagens/' + encodeURIComponent(a.listingId) + '/comprar', bbody, a.buyKey);
          a.bought = true; a.boughtAt = Date.now();
          steps.push({ step: 'comprar', ok: true, preco: l.precoMinor, at: a.boughtAt }); await sleep(2500);
        }
        a.mailKind = 'compra';
        c = { ...c, cmd: 'list' };
      }
      // 1. cancel (if the listing is still active); 'list' skips straight to listing from the inventory
      if (c.cmd === 'list') { steps.push({ step: 'cancelar', skipped: 'só anunciar do inventário' }); }
      const mine = c.cmd === 'list' ? { itens: [] } : await getApi('/rmt/minhas/listagens?status=ATIVA');
      const live = (mine.itens || []).find((l) => l.id === a.listingId);
      if (live) {
        if (live.travadaAte && live.travadaAte > Date.now()) throw new Error('Anúncio travado até ' + new Date(live.travadaAte).toLocaleTimeString('pt-BR') + ' (regra do jogo: 1h após anunciar).');
        // body recorded from the game's own Cancelar button
        const cbody = { personagemDestinoId: me.id };
        if (dry) steps.push({ step: 'cancelar', would: { method: 'POST', path: '/rmt/listagens/' + a.listingId + '/cancelar', body: cbody } });
        else { await writeApi('/rmt/listagens/' + encodeURIComponent(a.listingId) + '/cancelar', cbody); steps.push({ step: 'cancelar', ok: true }); await sleep(2500); }
      } else if (c.cmd !== 'list') {
        const sold = await getApi('/rmt/minhas/listagens?status=VENDIDA');
        if ((sold.itens || []).some((l) => l.id === a.listingId)) { steps.push({ step: 'cancelar', skipped: 'este anúncio já foi VENDIDO: nada a fazer' }); return { steps, sold: true }; }
        steps.push({ step: 'cancelar', skipped: 'anúncio não está mais ativo (já cancelado): sigo para coletar e relistar' });
      }
      const mailRe = a.mailKind === 'compra' ? /Compra no Marketplace/ : /Anúncio cancelado/;
      const collectMail = async () => {
        let col = { found: false };
        for (let k = 0; k < (dry ? 1 : 3) && !col.collected; k++) { col = await collectCancelled(a.nome, dry, mailRe); if (!col.collected && !col.found && !dry) await sleep(3000); else break; }
        steps.push({ step: 'coletar', ...col });
        return col;
      };
      if (c.cmd === 'pull') { if (a.collect && !dry) { await sleep(2500); await collectMail(); } return { steps }; }
      // 2. item back in the inventory? if not, collect its "Anúncio cancelado" mail
      let inv = await findInInventory(a, me.id), nudge = null;
      const waitInv = async (tries) => { for (let k = 0; k < tries && !inv; k++) { await sleep(3000); inv = await findInInventory(a, me.id); } };
      if (!inv && (c.cmd !== 'list' || a.mailKind === 'compra')) { await collectMail(); if (!dry) await waitInv(6); }
      else if (inv) steps.push({ step: 'coletar', skipped: 'item já está no inventário' });
      // 3. still invisible: the market's copy of the inventory is stale. Force it to re-read (nudge listing).
      if (!inv && !dry && a.allowNudge !== false) {
        const n = await nudgeInventory(me, a.itemId).catch((e) => ({ error: e.message }));
        if (n && n.id) { nudge = n; steps.push({ step: 'atualizar inventário', ok: true, note: `anunciei 1 ${n.nome} a ${n.price} só para o mercado reler o inventário; cancelo depois da trava de 1h` }); await waitInv(10); }
        else steps.push({ step: 'atualizar inventário', note: 'não consegui: ' + ((n && n.error) || '?') });
      }
      if (!inv) { if (dry) steps.push({ step: 'anunciar', would: 'depois de cancelar e coletar, procuraria o item no inventário e anunciaria a ' + a.precoMinor }); else throw Object.assign(new Error('O item ainda não aparece no inventário do mercado. Se ele está no Correio, colete na mão; a fila tenta de novo sozinha.'), { steps, nudge }); return { steps }; }
      // 3. list again
      const qty = inv.item.quantidade || 1, total = Math.round(a.precoMinor * qty);
      if (inv.precoMinimoMinor && total < inv.precoMinimoMinor) throw new Error('Preço abaixo do mínimo do jogo (' + inv.precoMinimoMinor + ').');
      const body = { personagemId: me.id, origem: inv.origem, posicao: inv.posicao, identidade: inv.identidade, quantidade: qty, precoMinor: total, moeda: 'ZENY' };
      if (dry) { steps.push({ step: 'anunciar', would: { method: 'POST', path: '/rmt/listagens', body: { ...body, identidade: '(do inventário)' } } }); return { steps }; }
      let res;
      try { res = await writeApi('/rmt/listagens', body); }
      catch (e) {
        // right after another listing the inventory positions shift (400 pedido-invalido): re-read and retry once
        if (!/400/.test(e.message)) throw e;
        await sleep(3000);
        const again = await findInInventory(a, me.id);
        if (!again) throw e;
        res = await writeApi('/rmt/listagens', { ...body, origem: again.origem, posicao: again.posicao, identidade: again.identidade });
      }
      steps.push({ step: 'anunciar', ok: true, listingId: res && (res.id || res.listagem?.id || res.anuncio?.id) });
      return { steps, nudge };
    }
    {
      // Only ONE executor may answer. Older copies left in this tab (earlier RCI Sync runs) answer only when the
      // message comes from S.pop, so clearing S.pop silences them; this copy checks its own version + window instead.
      if (S.cmdHandler) window.removeEventListener('message', S.cmdHandler);
      S.pop = null;
      const myVersion = (S.cmdVersion = Math.random().toString(36).slice(2));
      S.cmdPop = pop;
      S.cmdBusy = false;
      S.cmdHandler = async (e) => {
        if (myVersion !== S.cmdVersion) return;
        if (e.origin !== ORIGIN || !e.data || e.data.rci !== 'cmd' || !e.data.nonce || e.source !== S.cmdPop) return;
        const c = e.data, reply = (payload) => S.cmdPop && !S.cmdPop.closed && S.cmdPop.postMessage({ rci: 'data', nonce: c.nonce, kind: 'cmd-result', payload: { id: c.id, ...payload } }, ORIGIN);
        if (S.cmdBusy) return reply({ ok: false, error: 'Outro comando ainda está rodando.' });
        S.cmdBusy = true; S.work && S.work.add('cmd');
        clearTimeout(S.closeTimer);
        S.ui && S.ui.setState('busy');
        try {
          if (!S.auth && !(await refreshSession())) throw new Error('Sem sessão: não consegui abrir o Mercado no jogo.');
          let r;
          try { r = await execCommand(c); }
          catch (err) {
            // token expired mid-command: read a fresh one and try once more (write calls carry an Idempotency-Key per try,
            // but a 401 means the server refused the call, so nothing was done)
            if (!/HTTP 401/.test(err.message) || !(await refreshSession())) throw err;
            r = await execCommand(c);
          }
          reply({ ok: true, ...r }); S.say && S.say('Fila: ' + (c.args.dryRun ? 'simulação de ' : '') + c.cmd + ' ' + (c.args.nome || '') + ' ✔'); }
        catch (err) { reply({ ok: false, error: String(err.message || err), steps: err.steps, nudge: err.nudge }); S.say && S.say('Fila: erro em ' + (c.args.nome || '') + ': ' + err.message); }
        finally {
          S.cmdBusy = false; S.work && S.work.delete('cmd');
          // queued commands come a few seconds apart: keep the Correio open between them, close it when the queue goes quiet
          S.closeTimer = setTimeout(() => { if (!S.cmdBusy) closeWin('correio'); }, 15000);
          if (S.ui && S.watching) S.ui.next(Math.max(1000, (S.nextAt || 0) - Date.now())); }
      };
      window.addEventListener('message', S.cmdHandler);
    }

    /* ---------- make sure we have the session + endpoints (opens Mercado > Gerenciar if needed) ---------- */
    const mercado = () => gw.document.getElementById('MercadoIdle')?.shadowRoot;
    const clickText = (re) => {
      const sr = mercado(); if (!sr) return false;
      const b = [...sr.querySelectorAll('button')].find((x) => x.offsetParent && re.test((x.innerText || '').trim()));
      if (b) { b.click(); return true; }
      return false;
    };
    const need = () => !S.auth || !S.tpl.mine || !S.tpl.hist;
    if (need()) {
      status('Lendo a sessão do Mercado…');
      // open the Mercado by itself (closed again right after: from here on everything goes through the API)
      if (!isOpen('mercado') && !(await openWin('mercado'))) status('➜ Não achei o botão do Mercado: abra o Mercado Central no jogo (estou esperando)…');
      for (let i = 0; i < 240 && need(); i++) {
        check();
        if (clickText(/^Gerenciar$/)) {
          await sleep(1500);
          clickText(/^Minhas Vendas$/); await sleep(1200);
          clickText(/^Histórico$/); await sleep(1500);
          clickText(/^Comprar$/);
        } else if (i % 20 === 19 && !isOpen('mercado')) await openWin('mercado');
        await sleep(500);
      }
      closeWin('mercado');
      if (!S.auth) throw new Error('Não consegui a sessão do jogo. Abra o Mercado Central e clique de novo.');
    }

    /* ---------- which account is this? main, conta 2 (its own listing slots) or a character the server ignores ---------- */
    /* The pause flag lives on in this tab between runs: a session that went idle before this click would block every
       read below forever (2026-12-04: conta 2 hung here after a re-click). The player just clicked: reopen it now. */
    if (NET.paused || !S.auth) { status('Sessão do mercado ociosa: reabrindo o Mercado…'); await refreshSession().catch(() => false); }
    // Which account is this? Asked through the command lane (not held by the pause). Until it is known nothing that
    // writes runs: a tab that can't tell must never act as the main account.
    S.role = null; S.charId = null; S.charNome = '';
    for (let tries = 0; !S.role; tries++) {
      check();
      let why = '';
      try {
        if (NET.paused || !S.auth) await refreshSession().catch(() => false);
        why = 'lendo o personagem';
        const eu = await getApi('/rmt/eu', 'cmd');
        const pc = (eu.personagens || []).find((x) => x.noJogo) || {};
        S.charId = pc.id || null; S.charNome = pc.nome || '';
        let ids = null;
        try { ids = ((await getApi('/rmt/minhas/listagens?status=ATIVA', 'cmd')).itens || []).map((a) => a.id); } catch (e) {}
        if (!S.charId) why = 'nenhum personagem no jogo agora';
        why = S.charId ? 'o painel (aba RCI) não respondeu em 30 s' : why;
        const who = S.charId ? await rpc('/api/whoami', { acct: S.charId, nome: S.charNome, zeny: pc.zeny, ids }) : null;
        if (who && who.role) S.role = who.role;
      } catch (e) { if (/cancelado/.test(String(e && e.message))) throw e; why += ': ' + (e && e.message); }
      if (!S.role) { status(`Não consegui identificar a conta (${why}). Tento de novo em 20 s… (${tries + 1})`); await sleep(20000); }
    }
    if (S.role === 'alt') status(`Conta 2 (${S.charNome || 'personagem'}): só o piloto e os alertas rodam aqui; a leitura do mercado fica com a conta principal.`);
    if (S.role === 'off') status('Este personagem não é a conta principal e a conta 2 está desligada (Piloto › Conta 2): só os alertas rodam aqui.');

    /* ---------- bag advisor: a tag on every tile of the Mochila (NPC / maybe / list / locked) ----------
       The game's tiles carry only a slot number and an icon, so each tile is identified by reading its own tooltip
       (name, refine, runes), then matched to the market's view of the bag (/rmt/elegiveis). The local server decides:
       market value = rune model capped by the cheapest equal-or-better listing; NPC prices are learned from the
       NPC's own sell window. Runs while this sync runs; it only reads, it never sells anything. */
    (function startBagAdvisor() {
      if (S.bagStop) S.bagStop();
      if (S.role === 'off') return;      // conta 2 gets the advisor too (NPC or not); it never lists its own gear
      let alive = true;
      S.bagStop = () => { alive = false; };
      const doc = gw.document;
      const mochila = () => doc.getElementById('MochilaIdle')?.shadowRoot;
      const rk = (o) => (o || []).map((x) => String(x.texto || x).replace(' variável', '').trim()).sort().join('/');
      const keyOf = (id, ref, runes) => id + '|' + (ref || 0) + '|' + rk(runes);
      const tiles = new Map();      // slot index -> { sig, key }
      const verdicts = new Map();   // item key -> verdict from the server
      const npcSeen = {};           // itemId -> price already sent
      let lastBagSig = null, eligBusy = null, tilesVer = 0, elig = [], base = {}, eligAt = 0, reqSeq = 0, lastAsk = '', npcLearnAt = 0, charId = null;
      let off = false; try { off = localStorage.rciBagOff === '1'; } catch (e) {}
      let focusNpc = false;
      const fmt = (n) => n == null ? '?' : n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace('.0', '') + 'M' : n >= 1000 ? Math.round(n / 1000) + 'k' : String(Math.round(n));
      const zeny = (n) => n == null ? '?' : Math.round(n).toLocaleString('pt-BR') + ' z';
      const iconId = (el) => Number(((el && el.querySelector('img') || {}).src || '').match(/item\/(\d+)\.png/)?.[1] || 0);
      // what a tile looks like (picture + rune dots) and where it is; an item keeps its look when it moves
      const lookOf = (t) => iconId(t) + '|' + [...t.querySelectorAll('.mo-runa')].map((r) => r.dataset.r).join('');
      const sigOf = (t) => t.dataset.index + '|' + lookOf(t);
      const lookOfSig = (sig) => sig.slice(sig.indexOf('|') + 1);
      /* Identities survive a restart of the script: saved per character in this browser, restored at start (a tile whose
         slot and look are unchanged keeps its identity, no tooltip read). Checked once against the market's own copy of
         the bag; any look that doesn't add up is read again. */
      const STORE = 'rciBagTiles';
      let restored = false, savedVer = -1;
      function restoreTiles() {
        try {
          const j = JSON.parse(localStorage[STORE] || 'null');
          if (!j || j.char !== S.charId || Date.now() - j.at > 7 * 864e5) return;
          for (const [idx, info] of j.tiles || []) tiles.set(String(idx), info);
          restored = tiles.size > 0;
        } catch (e) {}
      }
      function saveTiles() {
        if (savedVer === tilesVer) return; savedVer = tilesVer;
        try { localStorage[STORE] = JSON.stringify({ char: S.charId, at: Date.now(), tiles: [...tiles.entries()].slice(0, 400) }); } catch (e) {}
      }
      /* The bag changed (item added, removed, moved, sorted). Keep what can't be wrong, re-read only the rest:
         - a look with one known identity (every copy seen had the same runes) and no more copies than before: same item,
           whatever slot it moved to;
         - a look shared by copies with different runes: kept only if none of those tiles moved; otherwise all re-read;
         - a new look, or more copies of a look than before: read. */
      function reassign(allTiles) {
        const prevBy = new Map();
        for (const [idx, info] of tiles) { const c = lookOfSig(info.sig); if (!prevBy.has(c)) prevBy.set(c, []); prevBy.get(c).push({ idx, info }); }
        const nowBy = new Map();
        for (const t of allTiles) { if (!iconId(t)) continue; const c = lookOf(t); if (!nowBy.has(c)) nowBy.set(c, []); nowBy.get(c).push(t); }
        const next = new Map();
        for (const [c, ts] of nowBy) {
          const prev = prevBy.get(c) || [];
          if (!prev.length) continue;
          const keys = new Set(prev.map((x) => x.info.key));
          if (keys.size === 1) {
            if (ts.length > prev.length) continue;   // a new copy arrived and could carry other runes: read them all
            const info = prev[0].info;
            for (const t of ts) next.set(t.dataset.index, { ...info, sig: sigOf(t) });
          } else {
            const same = ts.length === prev.length && ts.every((t) => { const p = tiles.get(t.dataset.index); return p && p.sig === sigOf(t); });
            if (same) for (const t of ts) next.set(t.dataset.index, tiles.get(t.dataset.index));
          }
        }
        tiles.clear(); for (const [k, v] of next) tiles.set(k, v);
        tilesVer++;
      }
      // after a restart: the market's copy of the bag must hold at least as many of each item as the restored tiles say
      function checkRestored() {
        if (!restored || !elig.length) return;
        restored = false;
        const have = new Map(); for (const x of elig) { const k = keyOf(x.item.itemId, x.item.refino, x.item.opcoes); have.set(k, (have.get(k) || 0) + 1); }
        const want = new Map(); for (const info of tiles.values()) want.set(info.key, (want.get(info.key) || 0) + 1);
        const bad = new Set(); for (const [idx, info] of tiles) if ((want.get(info.key) || 0) > (have.get(info.key) || 0)) bad.add(lookOfSig(info.sig));
        if (!bad.size) return;
        for (const [idx, info] of [...tiles]) if (bad.has(lookOfSig(info.sig))) tiles.delete(idx);
        tilesVer++;
      }

      // read one tile's tooltip: hover it, read, leave (about 60 ms; the tooltip closes again)
      // scrolling moves/recycles tiles under the tooltip: nothing is read while the bag scrolls, and for 600 ms after
      let scrollAt = 0;
      const scrolling = () => Date.now() - scrollAt < 600;
      // your own mouse over the bag also opens tooltips: wait until it has been away for a moment
      let userAt = 0, scanState = '', scanTotal = 0, scanDone = 0, scanFail = 0, midAsk = null, serverDown = false;
      const busyUser = () => scrolling() || Date.now() - userAt < 800;
      // identify one tile carefully: read its tooltip twice, 150 ms apart, and keep it only if both reads agree,
      // the tile did not change in between, and each read matches the tile's picture and rune count. Slower, but sure.
      async function identify(t) {
        const sr = mochila(), sig0 = sigOf(t);
        let first = null;
        for (let k = 0; k < 2; k++) {
          if (busyUser() || sigOf(t) !== sig0) return null;
          const r = t.getBoundingClientRect();
          const o = { bubbles: true, composed: true, clientX: r.x + 5, clientY: r.y + 5 };
          for (const ty of ['pointerover', 'mouseover', 'mousemove']) t.dispatchEvent(new MouseEvent(ty, o));
          await sleep(120);
          const got = !busyUser() && sigOf(t) === sig0 ? readDica(sr, t) : null;
          for (const ty of ['pointerout', 'mouseout', 'mouseleave']) t.dispatchEvent(new MouseEvent(ty, o));
          if (!got) return null;
          if (k === 0) { first = got; await sleep(150); }
          else return got.key === first.key ? got : null;
        }
        return null;
      }
      // the tooltip must prove it belongs to this tile: same item picture (when it shows one) and same number of runes
      function readDica(sr, t) {
        const d = sr.querySelector('.mo-dica');
        if (!d || !d.offsetParent) return null;
        const name = (d.innerText || '').split('\n')[0].trim(), runes = [...d.querySelectorAll('.ri-runa-texto')].map((x) => x.textContent.trim());
        if (!name) return null;
        const id = iconId(t), dicaId = iconId(d);
        if (!id || (dicaId && dicaId !== id)) return null;
        if (t.querySelectorAll('.mo-runa').length !== runes.length) return null;
        const ref = Number((name.match(/^\+(\d+)\s/) || [])[1] || 0);
        return { key: keyOf(id, ref, runes), itemId: id, refino: ref, nome: name.replace(/^\+\d+\s/, '').replace(/\s*\[\d+\]\s*$/, ''), opcoes: runes.map((texto) => ({ texto })) };
      }
      // Scrolling marks the time (pauses all reads) and repaints at once, so a moved tile never keeps an old badge.
      let rafPaint = 0;
      function watchHover(sr) {
        if (sr.__rciHover) return; sr.__rciHover = true;
        // only a real change of scroll position counts: opening a tooltip or redrawing badges also fires "scroll" events,
        // and counting those paused the reads forever (v25/v26 bug)
        const pos = new WeakMap();
        sr.addEventListener('scroll', (e) => {
          const el = e.target, p = el && el.scrollTop != null ? el.scrollTop + ',' + el.scrollLeft : '';
          if (pos.get(el) === p) return;
          const first = !pos.has(el); pos.set(el, p); if (first) return;
          scrollAt = Date.now(); if (!rafPaint) rafPaint = requestAnimationFrame(() => { rafPaint = 0; paint(); });
        }, true);
        sr.addEventListener('wheel', (e) => { if (e.isTrusted) scrollAt = Date.now(); }, { capture: true, passive: true });
        // no updates from your hovering: it only pauses the reads while your mouse is over the bag
        sr.addEventListener('pointermove', (e) => { if (e.isTrusted) userAt = Date.now(); }, { capture: true, passive: true });
      }

      let precosAt = 0, bagFail = 0;
      async function refreshMarketView() {
        // stamp first: a failure must not turn into a retry every 1.5 s; failures back off from 30 s up to 15 min
        eligAt = Date.now();
        try {
          if (!charId) charId = (await getApi('/rmt/eu', 'bg')).personagens.find((p) => p.noJogo).id;
          const e = await getApi('/rmt/elegiveis?personagemId=' + charId, 'bg');
          if (Date.now() - precosAt > 36e5) { const pr = await getApi('/rmt/mercado/precos', 'bg').catch(() => null); if (pr && pr.precos) { base = pr.precos; precosAt = Date.now(); } }
          elig = (e.itens || []).filter((x) => x.origem === 'inventario' && x.item);
          bagFail = 0; eligAt = Date.now();   // fresh copy: ask the server again
        } catch (err) { bagFail++; eligAt = Date.now() + Math.min(15 * 60000, 30000 * 2 ** bagFail) - 10 * 60000; throw err; }
      }
      const ask = () => new Promise((resolve) => {
        const reqId = ++reqSeq;
        const uniq = new Map();
        for (const x of elig) {
          const k = keyOf(x.item.itemId, x.item.refino, x.item.opcoes);
          if (!uniq.has(k)) uniq.set(k, { key: k, itemId: x.item.itemId, nome: x.item.nome, refino: x.item.refino || 0, cartas: x.item.cartas, opcoes: x.item.opcoes, quantidade: x.item.quantidade || 1, categoria: x.item.categoria, motivo: x.motivo });
        }
        // tiles the market's copy doesn't have yet (arrived by mail / bought after its last read, or the session is idle):
        // value them from the tooltip so every tile gets a badge. Display only: the autopilot works from the market's copy.
        for (const x of tiles.values()) if (x.itemId && !uniq.has(x.key)) uniq.set(x.key, { key: x.key, itemId: x.itemId, nome: x.nome, refino: x.refino, cartas: [], opcoes: x.opcoes, quantidade: 1, preview: true });
        const items = [...uniq.values()];
        const b = {}; for (const it of items) if (base[it.itemId]) b[it.itemId] = base[it.itemId];
        const t = setTimeout(() => { removeEventListener('message', on); resolve(false); }, 20000);
        function on(ev) {
          if (ev.origin !== ORIGIN || !ev.data || ev.data.rci !== 'bag' || ev.data.nonce !== nonce || ev.data.reqId !== reqId) return;
          clearTimeout(t); removeEventListener('message', on);
          verdicts.clear(); for (const v of ev.data.verdicts || []) { if (uniq.get(v.key)?.preview) v.preview = true; verdicts.set(v.key, v); }
          resolve(true);
        }
        addEventListener('message', on);
        send('bag', { reqId, acct: S.charId, items, base: b });
      });

      const CSS = `.rci-tag{position:absolute;left:1px;bottom:1px;z-index:3;font:700 9px/12px system-ui,sans-serif;padding:0 3px;border-radius:4px;color:#111;pointer-events:none;letter-spacing:.2px;box-shadow:0 0 0 1px #0006}
.mo-item{position:relative}
.rci-tag.npc{background:#5fd47e}.rci-tag.talvez{background:#f1d36b}.rci-tag.mercado{background:#f0a73a}.rci-tag.travado{background:#9aa0a6}.rci-tag.carta{background:#c79cff}
.rci-tag.flag{pointer-events:auto;cursor:pointer}.rci-tag.f-manter{background:#7fb3ff}.rci-tag.f-vender{background:#ff7a59;color:#fff}.rci-tag.f-npc{background:#5fd47e;outline:1px dashed #111}.rci-tag.f-conta2{background:#b48cff;color:#111}.rci-tag.f-piloto{background:#4fc3f7;color:#111;cursor:default}
.rci-dim .mo-item:not(.rci-is-npc){opacity:.28}
.rci-bar{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:4px 0 6px;padding:5px 8px;border-radius:8px;background:#14161bee;color:#eee;font:12px/1.35 system-ui,sans-serif}
.rci-bar b{color:#e7c46a}.rci-bar .k{display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:3px;vertical-align:-1px}
.rci-bar button{background:#2a2d35;color:#ddd;border:1px solid #555;border-radius:6px;padding:1px 7px;cursor:pointer;font:12px system-ui}
.rci-bar button.on{background:#2f6b40;border-color:#5fd47e;color:#fff}
.ns-item{position:relative}.rci-ns{position:absolute;right:62px;top:2px;font:700 9px/12px system-ui;padding:0 3px;border-radius:4px;color:#111;pointer-events:none}`;
      // keep/sell flags set by clicking a badge (the autopilot obeys them): auto -> manter -> vender -> npc -> auto
      // conta 2 never lists its own things: there a tag only says keep it or sell it to the NPC
      const FLAGS = S.role === 'alt' ? [null, 'manter', 'vender', 'npc'] : [null, 'manter', 'vender', 'npc', 'conta2'];
      const FLAG_TXT = { manter: '🔒 manter', vender: 'vender!', npc: 'NPC ✓', conta2: '📦 conta 2', piloto: '🤖 piloto' };
      const label = (v) => v.flag ? FLAG_TXT[v.flag] : v.v === 'npc' ? 'NPC' : v.v === 'travado' ? 'trav.' : v.v === 'carta' ? 'carta' : v.v === 'uso' ? '' : fmt(v.list ?? v.net);
      const why = (v) => {
        const a = [];
        if (v.v === 'mercado') a.push(v.list != null ? `ANUNCIAR: o piloto anuncia a ${zeny(v.list)} (você recebe ~${zeny(v.net)} depois da taxa de 5%).` : `ANUNCIAR: vale uns ${zeny(v.net)} líquido no mercado.`);
        if (v.v === 'talvez') a.push(`TALVEZ: valeria ${zeny(v.list != null ? v.unit : v.net)} no mercado (~${zeny(v.net)} líquido), mas abaixo do seu mínimo de mercado vende devagar. Venda no NPC se precisar de espaço.`);
        if (v.v === 'npc') a.push('NPC: não compensa anunciar' + (v.net != null ? ` (mercado ~${zeny(v.net)})` : '') + '.');
        if (v.v === 'travado') a.push('Travado contra venda por você: não mexo.');
        if (v.v === 'carta') a.push('Tem carta: tire a carta antes de vender no NPC (o NPC leva a carta junto).');
        a.push(`NPC paga: ${v.npc != null ? zeny(v.npc) : 'ainda não sei (abra a aba Vender de um NPC uma vez)'}`);
        if (v.cheapest != null) a.push(`Anúncio igual ou melhor mais barato: ${zeny(v.cheapest)} (${v.rivals} parecidos à venda)`);
        if (v.stock != null) a.push(`Estoque deste item no mercado: ${v.stock}`);
        a.push('Base: ' + v.how + (v.conf ? ` (confiança ${v.conf})` : ''));
        if (v.weaker) a.push(`Parecido com runas iguais ou piores pedindo ${zeny(v.weaker.price)}: ${v.weaker.opcoes.join(' / ')}`);
        if (v.preview) a.push('Prévia pela dica do item: o mercado ainda não leu este item (veio do correio ou a sessão está ociosa). O piloto só mexe nele depois que o mercado ler.');
        return a.join('\n');
      };

      function paint() {
        const sr = mochila(); if (!sr) return;
        watchHover(sr);
        if (!sr.getElementById('rci-bag-css')) { const st = document.createElement('style'); st.id = 'rci-bag-css'; st.textContent = CSS; sr.appendChild(st); }
        const grade = sr.querySelector('.mo-grade'); if (!grade) return;
        let bar = sr.querySelector('.rci-bar');
        if (!bar) { bar = document.createElement('div'); bar.className = 'rci-bar'; grade.parentElement.insertBefore(bar, grade); }
        const c = { npc: [0, 0], talvez: [0, 0], mercado: [0, 0], carta: [0, 0], travado: [0, 0] };
        for (const t of grade.querySelectorAll('.mo-item')) {
          // a tile whose content changed since it was identified (scroll, sort, new item) shows no badge until re-read
          const info0 = tiles.get(t.dataset.index), info = info0 && info0.sig === sigOf(t) ? info0 : null, v = info && verdicts.get(info.key);
          let tag = t.querySelector('.rci-tag');
          t.classList.toggle('rci-is-npc', !!(v && v.v === 'npc'));
          if (off || !v || !label(v)) { if (tag) tag.remove(); continue; }
          if (!tag) { tag = document.createElement('span'); t.appendChild(tag); }
          const canFlag = v.v !== 'travado' && v.flag !== 'piloto';   // the autopilot's pieces: not yours to tag
          const cls = 'rci-tag ' + v.v + (canFlag ? ' flag' : '') + (v.flag ? ' f-' + v.flag : ''), txt = label(v);
          if (tag.className !== cls) tag.className = cls;
          if (tag.textContent !== txt) tag.textContent = txt;
          const tip = why(v) + (canFlag ? `

Clique na etiqueta: ${v.flag ? 'agora "' + v.flag + '"' : 'automático'} → ${FLAGS[(FLAGS.indexOf(v.flag || null) + 1) % FLAGS.length] || 'automático'}. ${S.role === 'alt' ? 'manter = nunca vai para o NPC; vender = a conta 2 anuncia (mínimo de 400k); NPC = pode vender no NPC. Sem etiqueta, a conta 2 não anuncia itens seus.' : 'O piloto automático obedece: manter = nunca vende; vender = anuncia mesmo abaixo de 150k; NPC = não anuncia; conta 2 = vai para a outra conta (troque no jogo, ela anuncia lá).'}` : v.flag === 'piloto' ? ' · Peça do piloto automático: ele anuncia sozinho. Nunca vai para o NPC.' : '');
          if (t.title !== tip) { t.title = tip; tag.title = tip; }
          if (canFlag && !tag.dataset.wired) {
            tag.dataset.wired = '1';
            const stop = (e) => { e.stopPropagation(); e.preventDefault(); };
            for (const ev of ['pointerdown', 'mousedown', 'mouseup', 'dblclick', 'contextmenu']) tag.addEventListener(ev, stop, true);
            tag.addEventListener('click', (e) => {
              stop(e);
              const cur = tiles.get(t.dataset.index), vv = cur && verdicts.get(cur.key); if (!vv) return;
              vv.flag = FLAGS[(FLAGS.indexOf(vv.flag || null) + 1) % FLAGS.length];
              send('bag-flag', { key: cur.key, flag: vv.flag });
              paint();
            }, true);
          }
          if (c[v.v]) { c[v.v][0]++; c[v.v][1] += v.v === 'npc' ? (v.npc || 0) : v.net || 0; }
        }
        grade.classList.toggle('rci-dim', focusNpc && !off);
        const known = [...verdicts.values()].some((v) => v.npcUnit != null);
        const html = off ? '<b>Conselheiro</b> desligado <button data-t>ligar</button>'
          : `<b>Conselheiro</b>`
          + (serverDown ? '<span style="color:#ff8a80">⚠ tracker offline: preços sem atualizar</span> ' : '')
          + (scanTotal && scanDone < scanTotal ? `<span style="opacity:.8">${scanState === 'pausa' ? '⏸ pausado (mouse/rolagem na mochila)' : '🔎 lendo'} ${scanDone}/${scanTotal}${scanFail ? ' · ' + scanFail + ' a reler' : ''}</span>` : '')
          + `<span><i class="k" style="background:#5fd47e"></i>NPC ${c.npc[0]}${c.npc[1] ? ' (~' + fmt(c.npc[1]) + ')' : ''}</span>`
          + `<span><i class="k" style="background:#f1d36b"></i>talvez ${c.talvez[0]} (~${fmt(c.talvez[1])})</span>`
          + `<span><i class="k" style="background:#f0a73a"></i>anunciar ${c.mercado[0]} (~${fmt(c.mercado[1])})</span>`
          + (c.carta[0] ? `<span><i class="k" style="background:#c79cff"></i>carta ${c.carta[0]}</span>` : '')
          + `<button data-f class="${focusNpc ? 'on' : ''}" title="apaga os outros e deixa só o que pode ir para o NPC">só NPC</button><button data-t>desligar</button>`
          + (known ? '' : '<span style="opacity:.7" title="o conselheiro aprende os preços do NPC sozinho">· abra a aba Vender de um NPC 1x para eu aprender os preços</span>');
        if (bar.dataset.h !== html) {
          bar.dataset.h = html; bar.innerHTML = html;
          bar.querySelector('[data-t]').onclick = () => { off = !off; try { localStorage.rciBagOff = off ? '1' : ''; } catch (e) {} paint(); };
          const f = bar.querySelector('[data-f]'); if (f) f.onclick = () => { focusNpc = !focusNpc; paint(); };
        }
      }

      // NPC sell window: learn the price of every item listed there, and tag its rows with the same verdict
      // NPC sell window: learn what the NPC pays, tag every row with the bag verdict, and offer to pre-select the
      // NPC-worthy rows (it only fills the game's quantity boxes; you still press "Vender" yourself)
      const NS_CSS = `.ns-item{position:relative}
.rci-ns{position:absolute;left:auto;bottom:auto;right:150px;top:50%;transform:translateY(-50%);font:700 10px/14px system-ui;padding:0 5px;border-radius:4px;color:#111;pointer-events:none;box-shadow:0 0 0 1px #0006}
.rci-ns.npc{background:#5fd47e}.rci-ns.talvez{background:#f1d36b}.rci-ns.mercado{background:#f0a73a}.rci-ns.travado,.rci-ns.manter{background:#9aa0a6}.rci-ns.carta{background:#c79cff}
.ns-item.rci-keep{opacity:.5}.ns-item.rci-sell{box-shadow:inset 3px 0 0 #5fd47e}
.rci-nsbar{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:4px 0;padding:5px 8px;border-radius:8px;background:#14161bee;color:#eee;font:12px/1.35 system-ui,sans-serif}
.rci-nsbar b{color:#e7c46a}.rci-nsbar button{background:#2f6b40;color:#fff;border:1px solid #5fd47e;border-radius:6px;padding:1px 8px;cursor:pointer;font:12px system-ui}`;
      const sellable = (v) => v && v.flag !== 'manter' && v.flag !== 'vender' && v.flag !== 'piloto' && v.flag !== 'conta2' && v.v !== 'travado' && v.v !== 'carta' && (v.flag === 'npc' || v.v === 'npc');
      function npcWindow() {
        const roots = [doc, ...[...doc.querySelectorAll('[id]')].filter((e) => e.shadowRoot).map((e) => e.shadowRoot)];
        const root = roots.find((r) => r.querySelector('.ns-item'));
        if (!root) return;
        // the store opens either with Comprar/Vender tabs or straight in "Vender itens" mode (no tab selected)
        const selling = root.querySelector('.ns-lado[data-lado="1"][aria-selected="true"]') || /vender/i.test((root.querySelector('.ns-title') || {}).textContent || '');
        if (!selling) return;
        if (!root.querySelector('#rci-ns-css') && root !== doc) { const st = document.createElement('style'); st.id = 'rci-ns-css'; st.textContent = NS_CSS; root.appendChild(st); }
        const fresh = {}, rows = [...root.querySelectorAll('.ns-item')];
        let nSell = 0, zSell = 0, nKeep = 0, nUnknown = 0;
        for (const row of rows) {
          const id = Number(((row.querySelector('.ns-icone') || {}).src || '').match(/item\/(\d+)\.png/)?.[1] || 0);
          const p = Number(((row.querySelector('.ns-preco-atual') || {}).textContent || '').replace(/[^\d]/g, ''));
          if (id && Number.isFinite(p) && npcSeen[id] !== p) { fresh[id] = p; npcSeen[id] = p; }
          // trust the cached identity only if this row still shows the same item with the same number of runes
          const info0 = tiles.get(row.dataset.index);
          const rs = row.querySelector('.ns-runas');
          const nR = Number(((rs && rs.getAttribute('aria-label')) || '').match(/^(\d+)/)?.[1] || 0);
          const info = info0 && info0.itemId === id && (info0.opcoes || []).length === nR ? info0 : null, v = info && verdicts.get(info.key);
          let tag = row.querySelector('.rci-ns');
          if (!v || off || v.v === 'uso') { if (tag) tag.remove(); row.classList.remove('rci-keep', 'rci-sell'); if (!v && !off) nUnknown++; continue; }
          if (!tag) { tag = document.createElement('span'); row.appendChild(tag); }
          const sell = sellable(v);
          const txt = v.flag === 'manter' ? '🔒 manter' : sell ? 'vender ✓' : v.v === 'mercado' ? 'mercado ' + fmt(v.list ?? v.net) : v.v === 'talvez' ? 'talvez ' + fmt(v.list != null ? v.unit : v.net) : v.v === 'travado' ? 'travado' : v.v === 'carta' ? 'tire a carta' : v.flag === 'vender' ? 'mercado (marcado)' : label(v);
          const cls = 'rci-ns ' + (v.flag === 'manter' ? 'manter' : sell ? 'npc' : v.v);
          if (tag.className !== cls) tag.className = cls;
          if (tag.textContent !== txt) tag.textContent = txt;
          row.classList.toggle('rci-sell', sell); row.classList.toggle('rci-keep', !sell);
          const tip = why(v); if (row.title !== tip) row.title = tip;
          if (sell) { nSell++; zSell += p || 0; } else nKeep++;
        }
        // the bar above the list
        const list = root.querySelector('.ns-lista');
        let bar = root.querySelector('.rci-nsbar');
        if (off) { if (bar) bar.remove(); }
        else if (list) {
          if (!bar) { bar = document.createElement('div'); bar.className = 'rci-nsbar'; list.parentElement.insertBefore(bar, list); }
          const html = `<b>Conselheiro</b><span>vender ✓ ${nSell} (${zSell.toLocaleString('pt-BR')} z)</span><span>· guardar ${nKeep}</span>`
            + (nUnknown ? `<span style="opacity:.7">· ${nUnknown} sem análise (abra a Mochila nessa aba 1x)</span>` : '')
            + (nSell ? `<button data-pick>Marcar os ${nSell} "vender ✓"</button>` : '');
          if (bar.dataset.h !== html) {
            bar.dataset.h = html; bar.innerHTML = html;
            const b = bar.querySelector('[data-pick]');
            if (b) b.onclick = (e) => {
              e.stopPropagation();
              // only rows still at 0: press the row's own "Tudo" button, never the shop's sell button
              for (const row of root.querySelectorAll('.ns-item.rci-sell')) { const q = row.querySelector('.ns-qtd-in'), mx = row.querySelector('.ns-max'); if (mx && q && Number(q.value) === 0) mx.click(); }
            };
          }
        }
        // ask for new verdicts a moment later, once the server has saved the prices
        if (Object.keys(fresh).length) { send('npc-prices', { prices: fresh }); npcLearnAt = Date.now(); }
      }

      restoreTiles();
      (async () => {
        while (alive && S.gen === myGen && !cancelled && !linkGone()) {
          try {
            npcWindow();
            const sr = mochila();
            const open = sr && sr.querySelector('.mo-window.is-open') && sr.querySelector('.mo-grade');
            if (open && !off) {
              // the market read runs in the background: while the session is idle it waits, and the badges must not wait with it
              const bgRefresh = () => { if (!eligBusy) eligBusy = refreshMarketView().catch(() => {}).finally(() => { eligBusy = null; }); };
              if (Date.now() - eligAt > 10 * 60000) bgRefresh();
              // identify new or changed tiles only (a tile changes when its slot gets another item)
              let changed = false;
              // two copies that look alike (same picture + rune dots) can carry different runes: when the bag changes only
              // those looks are re-read; everything else keeps its identity (reassign). The first look after a restart
              // keeps the restored identities of unchanged slots.
              const allTiles = [...sr.querySelectorAll('.mo-grade .mo-item')];
              const bagSig = allTiles.map(sigOf).join(',');
              if (!scrolling() && bagSig !== lastBagSig) { if (lastBagSig !== null || restored) reassign(allTiles); lastBagSig = bagSig; }
              checkRestored();
              let fresh = 0; scanFail = 0;
              for (const t of allTiles) {
                if (!alive) break;
                if (busyUser()) { scanState = 'pausa'; break; }
                const sig = sigOf(t), cur = tiles.get(t.dataset.index);
                if (cur && cur.sig === sig) continue;
                if (!iconId(t)) continue;                 // empty slot
                scanState = 'lendo';
                const got = await identify(t);
                if (got) { tiles.set(t.dataset.index, { sig, ...got }); changed = true; tilesVer++; fresh++; }
                else scanFail++;
                // show progress as it goes: ask the server for every 12 new items instead of only at the end of the bag
                // never wait on it: if the local server is down the answer takes 20 s and the scan would stall
                if (fresh && fresh % 12 === 0 && !midAsk && !serverDown) midAsk = ask().then((ok) => { serverDown = !ok; paint(); }).finally(() => { midAsk = null; });
              }
              scanTotal = allTiles.filter((t) => iconId(t)).length;
              scanDone = allTiles.filter((t) => { const c = tiles.get(t.dataset.index); return c && c.sig === sigOf(t); }).length;
              if (scanState === 'lendo' && scanDone >= scanTotal) scanState = 'ok';
              // a tile the market does not know yet (just collected from mail): re-read the market's copy, at most every 30 s
              const keys = new Set(elig.map((x) => keyOf(x.item.itemId, x.item.refino, x.item.opcoes)));
              if (changed && [...tiles.values()].some((x) => !keys.has(x.key)) && Date.now() - eligAt > 2 * 60000) bgRefresh();
              const askSig = eligAt + '|' + npcLearnAt + '|' + (S.bagCfgAt || 0) + '|' + tilesVer;
              if (askSig !== lastAsk && Date.now() - npcLearnAt > 2000 && !midAsk) { lastAsk = askSig; midAsk = ask().then((ok) => { serverDown = !ok; if (!ok) lastAsk = ''; paint(); }).finally(() => { midAsk = null; }); }
              paint();
              saveTiles();
            } else if (sr) paint();
          } catch (e) { /* the advisor is a helper: never break the sync for it */ }
          await sleep(1500);
        }
      })();
    })();

    /* ---------- deal scanner: follows the market's own "Mais recentes" list ----------
       Each cycle reads the newest-listing pages (36 per page, the same request the game's Mercado makes) until it reaches
       what it saw last time, so it covers the WHOLE market with a handful of requests. Of the items that got new
       listings it opens only the few valuable, busy gear items (most valuable first) and the stackables whose list row
       already shows an ask well under the recent average sale. The local server judges each new listing. Deals are only
       ANNOUNCED (here and on the dashboard's Comprar tab); this loop never buys anything.
       Cadence follows the market's daily rhythm (UTC hours, from 3 days of data) and is always jittered. */
    (function startDealScanner() {
      if (S.scanStop) S.scanStop();
      const sc = plan.scan || {};
      S.scanOn = !!sc.on && S.role === 'main';   // the main tab scans for both accounts
      if (!S.scanOn) return;
      let alive = true, reqSeq = 0;
      S.scanStop = () => { alive = false; };
      const askServer = (payload) => new Promise((resolve) => {
        const reqId = 's' + (++reqSeq);
        const t = setTimeout(() => { removeEventListener('message', on); resolve(null); }, 30000);
        function on(ev) {
          if (ev.origin !== ORIGIN || !ev.data || ev.data.rci !== 'deals' || ev.data.nonce !== nonce || ev.data.reqId !== reqId) return;
          clearTimeout(t); removeEventListener('message', on); resolve(ev.data);
        }
        addEventListener('message', on);
        send('deals', { reqId, ...payload });
      });
      const slim = (a) => ({ id: a.id, precoMinor: a.precoMinor, qtd: (a.item && a.item.quantidade) || a.quantidade || 1, refino: (a.item && a.item.refino) || 0,
        cartas: a.item && a.item.cartas, opcoes: a.item && a.item.opcoes, criadaEm: a.criadaEm });
      const zz = (v) => (v >= 1e6 ? (v / 1e6).toFixed(2).replace('.', ',') + 'M' : Math.round(v / 1000) + 'k');
      const GEARC = new Set(['armas', 'armaduras', 'acessorios']), FUNGC = new Set(['cartas', 'consumiveis', 'visuais']);
      const readAt = new Map();                       // itemId -> when its listings were last read
      let lastSeen = Date.now() - 15 * 60000;         // first cycle: only what was listed in the last 15 minutes
      // minutes between scans by UTC hour: busy evening/night (BRT) every 10 min, quiet early morning every 60 min
      const cadence = () => {
        const h = new Date().getUTCHours();
        for (const [from, to, min] of sc.schedule || [[16, 3, 10], [3, 5, 20], [5, 12, 60], [12, 16, 20]]) if (from < to ? h >= from && h < to : h >= from || h < to) return min;
        return 20;
      };
      S.scanNow = null;
      (async () => {
        await sleep(rnd(30000, 90000));               // let the sync's own first reads go first
        while (alive && S.gen === myGen && !linkGone() && !cancelled) {
          const t0 = Date.now(); let fresh = 0;
          S.work.add('scan');
          try {
            // 1. newest listings first; stop at the first item we had already seen
            const rows = []; let top = 0;
            for (let p = 1; p <= (sc.maxPages || 4); p++) {
              const g = (await api(listUrl(p, 36, false, 'recente'), 'scan')).grupos || [];
              for (const x of g) { if ((x.maisRecenteEm || 0) > lastSeen) rows.push(x); top = Math.max(top, x.maisRecenteEm || 0); }
              if (!g.length || g.some((x) => (x.maisRecenteEm || 0) <= lastSeen)) break;
            }
            if (top) lastSeen = top;
            fresh = rows.length;
            // 2. gear: busy, valuable items only; a few reads per cycle, most valuable first; not re-read within 20 min
            const gearRows = rows.filter((x) => GEARC.has(x.categoria) && (x.vendas7Dias || 0) >= (sc.gearMinSales || 14) && (x.media7DiasMinor || 0) >= (sc.gearMinAvg || 150000)
              && Date.now() - (readAt.get(x.itemId) || 0) > 20 * 60000)
              .sort((a, b) => b.vendas7Dias * b.media7DiasMinor - a.vendas7Dias * a.media7DiasMinor).slice(0, sc.maxGear || 8);
            const gear = {};
            for (const x of gearRows) {
              if (!alive) break;
              const s = await api(API + 'rmt/mercado/item/' + x.itemId + '?moeda=ZENY', 'scan');
              gear[x.itemId] = (s.especiais || []).filter((a) => !a.minha).map(slim); readAt.set(x.itemId, Date.now());
            }
            // 3. stackables: opened only when the list row itself shows an ask 10%+ under the recent average sale
            const ref = sc.fungRef || {};
            const fung = [];
            for (const x of rows.filter((x) => FUNGC.has(x.categoria) && ref[x.itemId] && x.menorUnitarioMinor > 0 && x.menorUnitarioMinor <= ref[x.itemId] * 0.9).slice(0, 2)) {
              const d = await api(API + 'rmt/mercado/item/' + x.itemId + '/variacao?moeda=ZENY', 'scan');
              fung.push({ itemId: x.itemId, historico: (d.historico || []).slice(-7), anuncios: (d.anuncios || []).filter((a) => !a.minha).map(slim) });
            }
            let deals = [];
            if (Object.keys(gear).length || fung.length) { const r = await askServer({ at: Date.now(), gear, fung }); deals = (r && r.deals) || []; }
            S.scanLast = { at: Date.now(), fresh, gear: Object.keys(gear).length, fung: fung.length, deals: deals.length };
            const strong = deals.filter((d) => d.tier === 'A' || d.profit >= 300000);
            if (strong.length) {
              const best = strong[0];   // the server sends them best first
              if (S.autoOn) S.autoNow = true;
              S.lastDeal = { at: Date.now(), text: `${best.nome}${best.refino ? ' +' + best.refino : ''}${best.qty > 1 ? ' x' + best.qty : ''} por ${zz(best.price)} · revenda ~${zz(best.resale)} · lucro ~${zz(best.profit)}${strong.length > 1 ? ` (+${strong.length - 1})` : ''}` };
              say(`💰 ${strong.length} oferta(s): ${best.nome}${best.refino ? ' +' + best.refino : ''}${best.qty > 1 ? ' x' + best.qty : ''} por ${zz(best.price)} · revenda ~${zz(best.resale)} · lucro ~${zz(best.profit)}. Painel › Comprar.`, 'event');
            }
          } catch (e) { if (/cancelado/.test(String(e && e.message))) break; /* the scanner is a helper: never break the sync for it */ }
          // quiet market: stretch the wait; always jittered so the timing never repeats exactly
          const mins = cadence() * (fresh < 5 ? 1.5 : 1) * rnd(0.75, 1.3);
          const next = t0 + mins * 60000;
          S.work.delete('scan'); S.sched.scan = { from: Date.now(), to: next };
          while (alive && S.gen === myGen && !linkGone() && !cancelled && Date.now() < next && !S.scanNow) await sleep(Math.min(5000, Math.max(50, next - Date.now())));
          S.scanNow = null;
        }
      })();
    })();

    /* ---------- autopilot: applies the selling rules on its own (rules and limits live in server.mjs autoPlan) ----------
       Every ~75 min (jittered), only while the market session is alive: reads my listings + the market's copy of the
       bag, asks the server for a plan, reads the rivals it needs (≤ 8 items), asks again, then executes: cancels
       (reprices, expired placeholders) -> collect the mail -> wait for the game to save the bag -> new listings from the
       bag (the first one also makes the market re-read the bag) -> relist the cancelled pieces at the new price.
       Locked items, the coin hedge and anything flagged "manter" are never touched; nothing is ever bought. */
    (S.startAuto = function startAutopilot(cfg) {
      if (S.autoStop) S.autoStop();
      S.sched.auto = null;
      S.autoOn = !!cfg.on && S.role !== 'off'; S.autoDry = !!cfg.dry;
      if (!S.autoOn) return;
      let alive = true, seq = 0, me = null;
      S.autoStop = () => { alive = false; };
      const ask = (payload) => new Promise((resolve) => {
        const reqId = 'a' + (++seq);
        const t = setTimeout(() => { removeEventListener('message', on); resolve(null); }, 30000);
        function on(ev) {
          if (ev.origin !== ORIGIN || !ev.data || ev.data.rci !== 'auto' || ev.data.nonce !== nonce || ev.data.reqId !== reqId) return;
          clearTimeout(t); removeEventListener('message', on); resolve(ev.data.plan);
        }
        addEventListener('message', on);
        send('auto', { reqId, ...payload });
      });
      const it = (a) => a.item || {};
      const slimL = (a) => ({ id: a.id, status: a.status, precoMinor: a.precoMinor, criadaEm: a.criadaEm, travadaAte: a.travadaAte, itemId: it(a).itemId, nome: it(a).nome,
        refino: it(a).refino || 0, opcoes: it(a).opcoes || [], cartas: it(a).cartas || [], quantidade: it(a).quantidade || 1, categoria: it(a).categoria });
      const slimB = (z) => ({ posicao: z.posicao, podeListar: z.podeListar, motivo: z.motivo || null, itemId: z.item.itemId, nome: z.item.nome, refino: z.item.refino || 0,
        opcoes: z.item.opcoes || [], cartas: z.item.cartas || [], quantidade: z.item.quantidade || 1, categoria: z.item.categoria });
      const slimR = (a) => ({ id: a.id, precoMinor: a.precoMinor, qtd: it(a).quantidade || 1, refino: it(a).refino || 0, cartas: it(a).cartas, opcoes: it(a).opcoes });
      const rk = (o) => (o || []).map((x) => String(x.texto || x).replace(' variável', '').trim()).sort().join('/');
      // looser rune key: same stats and values, ignoring spacing/case/"variável" wording
      const rkLoose = (o) => (o || []).map((x) => String(x.texto || x).toLowerCase().replace(/vari[aá]vel/g, '').replace(/\s+/g, '')).sort().join('/');
      let lastElig = [];
      const bagRows = async () => { lastElig = ((await api(API + 'rmt/elegiveis?personagemId=' + me, 'auto')).itens || []).filter((z) => z.item); return lastElig.filter((z) => z.origem === 'inventario'); };
      let bagDeadline = 0;                       // set after the mail is collected: keep looking for pieces until then
      async function listFromBag(a) {
        // find the piece in the market's copy of the bag; a shifted position answers 400: re-read and retry.
        // The market sees collected mail only after the game saves the bag, so poll every ~12 s until the deadline.
        a.diag = null;
        for (let t = 0; t < 4 || Date.now() < bagDeadline; t++) {
          const q = a.qty || 1, rows = await bagRows();
          const ok = (z) => z.item.itemId === a.itemId && (z.item.refino || 0) === (a.refino || 0) && z.podeListar === true && !z.motivo;
          let z = rows.find((z) => ok(z) && (q > 1 || a.kind === 'fung' ? (z.item.quantidade || 1) >= q : (z.item.quantidade || 1) === 1 && rk(z.item.opcoes) === rk(a.opcoes)));
          if (!z && !(q > 1 || a.kind === 'fung')) z = rows.find((z) => ok(z) && (z.item.quantidade || 1) === 1 && rkLoose(z.item.opcoes) === rkLoose(a.opcoes));
          if (!z) {
            // say what the market does hold for this item, so a mismatch can be told from "not collected yet"
            const same = lastElig.filter((z) => z.item.itemId === a.itemId);
            a.diag = same.length ? same.map((z) => `${z.origem}${z.podeListar === true ? '' : ' bloqueado'}${z.motivo ? ' (' + z.motivo + ')' : ''} runas[${rk(z.item.opcoes)}]`).join('; ') + ` | quero [${rk(a.opcoes)}]`
              : `nenhum ${a.nome} no inventário do mercado (${lastElig.length} itens lidos): ainda no Correio?`;
            if (bagDeadline && a.kind !== 'fung' && S.role === 'main') await nudgeBag();   // conta 2: never lists its own things, not even a placeholder   // not visible yet: make the market re-read the bag (once per cycle)
            await sleep(Date.now() < bagDeadline ? rnd(10000, 14000) : rnd(4000, 7000)); continue;
          }
          try {
            // a stack sells only the quantity that was bought for it (never the player's own units)
            const j = await writeApi('/rmt/listagens', { personagemId: me, origem: z.origem, posicao: z.posicao, identidade: z.identidade, quantidade: q, precoMinor: a.to * q, moeda: 'ZENY' });
            return ((j && (j.listagem || j.anuncio)) || {}).id || (j && j.id) || 'ok';
          } catch (e) { if (!/400/.test(e.message)) throw e; await sleep(rnd(3000, 5000)); }
        }
        return null;
      }
      let nudged = false;
      async function nudgeBag() {
        if (nudged) return; nudged = true;
        const c = (await bagRows()).filter((z) => z.podeListar === true && !z.motivo && ['consumiveis', 'materiais'].includes(z.item.categoria) && (z.item.quantidade || 1) >= 20)
          .sort((x, y) => (y.item.quantidade || 1) - (x.item.quantidade || 1))[0];
        if (c) { try { await writeApi('/rmt/listagens', { personagemId: me, origem: c.origem, posicao: c.posicao, identidade: c.identidade, quantidade: 1, precoMinor: 9999999, moeda: 'ZENY' }); S.nudgeRes = { type: 'placeholder', nome: c.item.nome, ok: true }; } catch (e) {} await sleep(3000); }
      }
      async function collectMail() {
        const was = isOpen('correio');
        if (!(await openWin('correio'))) return false;
        await sleep(1500);
        const co = winRoot('correio');
        const btn = (re) => [...co.querySelectorAll('button')].find((b) => b.offsetParent && re.test((b.textContent || '').trim()));
        const up = btn(/^Atualizar$/); if (up) { up.click(); await sleep(2500); }
        const all = btn(/^Coletar todos os itens/); if (all) { all.click(); await sleep(5000); }
        if (!was) closeWin('correio');
        return true;
      }
      S.autoNow = null;
      (async () => {
        await sleep(rnd(120000, 240000));             // after the sync's own first reads
        while (alive && S.gen === myGen && !linkGone() && !cancelled) {
          const t0 = Date.now(); let summary = null;
          try {
            await wakeAlt();
            if (!NET.paused && S.auth) {
              S.work.add('auto');
              const eu = await api(API + 'rmt/eu', 'auto'), pc = (eu.personagens || []).find((p) => p.noJogo) || {};
              if (!me) me = pc.id;
              const who = { acct: S.charId || me, nome: S.charNome || pc.nome || '', zeny: pc.zeny };
              const mine = ((await api(API + 'rmt/minhas/listagens?status=ATIVA', 'auto')).itens || []).map(slimL);
              const bag = (await bagRows()).map(slimB);
              let p1 = await ask({ ...who, mine, bag });
              if (p1 && p1.on && p1.needRivals) {
                const rivals = {};
                for (const id of p1.needRivals) { const s = await api(API + 'rmt/mercado/item/' + id + '?moeda=ZENY', 'auto'); rivals[id] = (s.especiais || []).map(slimR); }
                p1 = await ask({ ...who, mine, bag, rivals });
              }
              const acts = (p1 && p1.actions) || [];
              S.autoSoon = (p1 && p1.soonMin) || 0;
              if (!p1 || !p1.on) summary = null;
              else if (p1.dry) summary = `Piloto (simulação): ${acts.length} ação(ões) planejada(s), nada foi feito. Veja no painel › Comprar.`;
              else if (!acts.length) summary = 'Piloto: nada a fazer agora.';
              else {
                const results = [];
                // 0. buys (only what the server approved inside the lab limits); each listing at the exact price it was found at
                const buys = acts.filter((a) => a.type === 'buy');
                for (const a of buys) {
                  let ok = true, err = null;
                  for (const L of a.listings || []) {
                    try { await writeApi('/rmt/listagens/' + encodeURIComponent(L.id) + '/comprar', { personagemDestinoId: me, precoEsperadoMinor: L.unit * (L.qtd || 1), quantidade: L.qtd || 1 }, (L.key = L.key || crypto.randomUUID())); }
                    catch (e) { ok = false; err = e.message; break; }
                  }
                  a.bought = ok; a.boughtAt = Date.now(); a.error = err;
                  if (!ok) results.push({ ...a, ok: false });
                }
                const cancels = acts.filter((a) => a.type === 'reprice' || a.type === 'pull');
                for (const a of cancels) {
                  try { await writeApi('/rmt/listagens/' + encodeURIComponent(a.listingId) + '/cancelar', { personagemDestinoId: me }); a.cancelled = true; if (a.type === 'pull') results.push({ ...a, ok: true }); }
                  catch (e) { results.push({ ...a, ok: false, error: e.message }); }
                }
                // the game saves the bag about a minute after the mail is collected; the market only sees it after that
                if (cancels.some((a) => a.cancelled) || buys.some((a) => a.bought) || acts.some((a) => a.type === 'listbuy')) {
                  await sleep(3000); await collectMail(); await sleep(rnd(15000, 20000));
                  bagDeadline = Date.now() + 4 * 60000;
                }
                for (const a of acts.filter((a) => a.type === 'list' || a.type === 'listbuy' || (a.type === 'buy' && a.bought))) {
                  try { const id = await listFromBag(a); results.push({ ...a, ok: !!id, newListingId: id, error: id ? null : 'não apareceu no inventário do mercado' + (a.diag ? ': ' + a.diag : '') }); }
                  catch (e) { results.push({ ...a, ok: false, error: e.message }); }
                }
                const re = acts.filter((a) => a.type === 'reprice' && a.cancelled);
                for (const a of re) {
                  try { const id = await listFromBag(a); results.push({ ...a, ok: !!id, newListingId: id, error: id ? null : 'não apareceu no inventário do mercado' + (a.diag ? ': ' + a.diag : '') }); }
                  catch (e) { results.push({ ...a, ok: false, error: e.message }); }
                }
                if (S.nudgeRes) { results.push(S.nudgeRes); S.nudgeRes = null; }
                // a buy that went through but could not be listed is still a buy: report it as bought (the next cycle lists it)
                for (const r of results) if (r.type === 'buy' && r.bought && !r.ok) { r.ok = true; r.newListingId = null; }
                send('auto-report', { acct: S.charId || me, results: results.map(({ type, nome, to, why, tradeId, newListingId, ok, error, boughtAt }) => ({ type, nome, to, why, tradeId, newListingId, ok, error, boughtAt })) });
                const okN = results.filter((r) => r.ok).length;
                summary = `Piloto: ${okN} de ${results.length} ação(ões) feita(s): ` + results.filter((r) => r.ok && r.type !== 'placeholder').map((r) => `${{ pull: 'retirei', list: 'anunciei', listbuy: 'anunciei', buy: 'comprei', reprice: 'baixei' }[r.type] || r.type} ${r.nome}${r.to ? ' a ' + Math.round(r.to / 1000) + 'k' : ''}`).join(', ');
              }
              S.autoLast = summary ? { at: Date.now(), text: summary } : S.autoLast;
            }
          } catch (e) { if (/cancelado/.test(String(e && e.message))) break; S.autoLast = { at: Date.now(), text: 'Piloto: erro ' + (e && e.message) }; }
          // keep the dashboard current: my listings (all statuses) + sales history after every cycle, not only on the
          // multi-hour full sync (the app showed prices from before the autopilot's changes)
          try {
            if (!NET.paused && S.auth && alive) {
              const listings = []; let counts = null, complete = true;
              for (const st of ['ATIVA', 'VENDIDA', 'CANCELADA']) {
                try {
                  const j = await api(API + 'rmt/minhas/listagens?status=' + st, 'auto');
                  counts = j.contagem || counts;
                  for (const a of j.itens || []) { const it = a.item || {}; listings.push({ id: a.id, status: a.status || st, moeda: a.moeda, precoMinor: a.precoMinor, liquidoMinor: a.liquidoVendedorMinor, taxaBps: a.taxaBps,
                    criadaEm: a.criadaEm, travadaAte: a.travadaAte, itemId: it.itemId, nome: it.nome, quantidade: it.quantidade || 1, refino: it.refino || 0,
                    cartas: it.cartas, slots: it.slots, opcoes: it.opcoes, categoria: it.categoria, tipo: it.tipo, raridade: it.raridade, icone: it.icone }); }
                } catch (e) { complete = false; }
              }
              let events = [];
              try { events = (await api(API + 'rmt/minhas/historico', 'auto')).eventos || []; } catch (e) {}
              if (listings.length) send('mine', { acct: S.charId || me, at: Date.now(), listings, events, counts, complete });
            }
          } catch (e) {}
          S.work.delete('auto');
          if (summary && !/nada a fazer/.test(summary)) say(summary, /simulação/.test(summary) ? 'info' : 'event');
          const soon = (S.autoSoon || 0) > 0;
          const next = soon ? Date.now() + S.autoSoon * 60000 * rnd(0.9, 1.3) : t0 + (cfg.everyMin || 75) * 60000 * rnd(0.8, 1.25);
          S.autoSoon = 0; nudged = false; bagDeadline = 0;
          S.sched.auto = { from: Date.now(), to: next };
          while (alive && S.gen === myGen && !linkGone() && !cancelled && Date.now() < next && !S.autoNow) await sleep(Math.min(5000, Math.max(50, next - Date.now())));
          S.autoNow = null;
        }
      })();
    })(plan.auto || {});

    let calls = 0;
    // Background read through the gate. 401 = the session went idle: the gate holds every background read until the game
    // itself makes a successful call again (the player is back), then this one is retried. Nothing reopens the session.
    const api = async (url, tag) => {
      for (let tries = 0; ; tries++) {
        check();
        calls++;
        const r = await net(url, { headers: { Authorization: S.auth } }, 'bg', tag || 'sync');
        if (r.status === 401) { if (!tries) say('Sessão do mercado ociosa: pausei as leituras até você voltar a jogar.'); continue; }
        if ((r.status === 429 || r.status >= 500) && tries < 4) { await sleep(5000 * (tries + 1)); continue; }
        if (!r.ok) throw new Error('HTTP ' + r.status + ' em ' + new URL(String(url)).pathname);
        return r.json();
      }
    };
    const summary = { at: Date.now() };

    /* ---------- alerts: every ~3 min, my market history (one read) -> the server; back come the alerts of both accounts
       (sales, buys, pieces to trade over to conta 2), shown here with a sound. ---------- */
    (function startAlerts() {
      if (S.alertStop) S.alertStop();
      let alive = true; S.alertStop = () => { alive = false; };
      let lastTr = '';
      const beep = () => { try { const c = new (window.AudioContext || window.webkitAudioContext)(), o = c.createOscillator(), g = c.createGain();
        o.frequency.value = 880; g.gain.value = 0.06; o.connect(g); g.connect(c.destination); o.start(); o.frequency.setValueAtTime(1320, c.currentTime + 0.12); o.stop(c.currentTime + 0.25); setTimeout(() => c.close(), 600); } catch (e) {} };
      (async () => {
        await sleep(rnd(20000, 40000));
        while (alive && S.gen === myGen && !linkGone() && !cancelled) {
          try {
            await wakeAlt();
            if (!NET.paused && S.auth) {
              let events = null, zeny;
              try { events = (await api(API + 'rmt/minhas/historico', 'alert')).eventos || []; } catch (e) {}
              if (S.role === 'alt') { try { zeny = ((await api(API + 'rmt/eu', 'alert')).personagens || []).find((p) => p.noJogo)?.zeny; } catch (e) {} }
              const r = await rpc('/api/poll', { acct: S.charId, events, zeny });
              if (r) {
                const al = r.alerts || [];
                for (const a of al) say(a.text, 'event');
                if (al.length) { beep(); try { if (typeof Notification !== 'undefined' && Notification.permission === 'granted') new Notification('RCI', { body: al.map((a) => a.text).join('\n'), tag: 'rci-alert' }); } catch (e) {} }
                const tr = (r.transfers || []).map((t) => `${t.nome}${t.refino ? ' +' + t.refino : ''} [${t.opcoes.join(', ')}]`).join(' · ');
                if (tr && tr !== lastTr) say(`📦 Para trocar com a conta 2 (${r.transfers.length}): ${tr}`, 'event');
                lastTr = tr;
              }
            }
          } catch (e) { if (/cancelado/.test(String(e && e.message))) break; }
          const next = Date.now() + rnd(150000, 230000);
          while (alive && S.gen === myGen && !linkGone() && !cancelled && Date.now() < next) await sleep(5000);
        }
      })();
    })();

    // conta 2 (or an ignored character): no market reads, no study, no watch; the autopilot and the alerts run above
    if (S.role !== 'main') {
      S.work.delete('sync'); S.ui.setState('ok');
      status(S.role === 'alt' ? 'Conta 2 pronta ✔ piloto + alertas ligados (deixe esta aba e a do painel abertas)' : 'Só alertas.');
      while (!cancelled && !linkGone() && S.gen === myGen) await sleep(5000);
      return;
    }

    /* ---------- 1. whole market list ---------- */
    status('Mercado: lendo lista…');
    // exactly the request the game's own Mercado makes (same parameters, same order, 36 per page)
    function listUrl(page, _per, _tpl, ordem) {
      const u = new URL(API + 'rmt/mercado/agrupado');
      for (const [k, v] of [['moeda', 'ZENY'], ['q', ''], ['em', 'nome'], ['ordem', ordem || 'menor-preco'], ['pagina', page], ['porPagina', 36]]) u.searchParams.set(k, v);
      return u;
    }
    const useTpl = false, usePer = 36;
    const first = await api(listUrl(1));
    const realPer = first.porPagina || usePer;
    const pages = Math.ceil((first.total || 0) / realPer);
    const items = new Map();
    const slimG = (g) => ({ itemId: g.itemId, nome: g.nome, categoria: g.categoria, tipo: g.tipo, icone: g.icone, moeda: g.moeda || 'ZENY',
      anuncios: g.anuncios, menorUnitarioMinor: g.menorUnitarioMinor, media7DiasMinor: g.media7DiasMinor, variacaoPercentual: g.variacaoPercentual,
      negociacoes: g.negociacoes, vendas7Dias: g.vendas7Dias, ultimaVenda: g.ultimaVenda, maisRecenteEm: g.maisRecenteEm, menorRefino: g.menorRefino, maiorRefino: g.maiorRefino });
    const addPage = (j) => (j.grupos || []).forEach((g) => items.set(g.itemId + '|' + (g.moeda || 'ZENY'), slimG(g)));
    addPage(first);
    for (let p = 2; p <= pages && p <= 400; p++) {
      const j = await api(listUrl(p, usePer, useTpl));
      if (!j.grupos || !j.grupos.length) break;
      addPage(j);
      if (p % 5 === 0 || p === pages) status(`Mercado: página ${p}/${pages} (${items.size} itens)`);
    }
    send('market', { at: Date.now(), total: first.total, pages, items: [...items.values()], query: useTpl ? 'template do jogo' : 'todas as categorias' });
    summary.market = items.size;
    status(`Mercado: ${items.size} de ${first.total} itens.`);

    /* ---------- 2. my listings + history ---------- */
    const listings = []; let counts = null, complete = true;
    if (S.tpl.mine) {
      for (const st of ['ATIVA', 'VENDIDA', 'CANCELADA']) {
        const u = new URL(S.tpl.mine); u.searchParams.set('status', st);
        try {
          const j = await api(u);
          counts = j.contagem || counts;
          for (const a of j.itens || []) {
            const it = a.item || {};
            listings.push({ id: a.id, status: a.status || st, moeda: a.moeda, precoMinor: a.precoMinor, liquidoMinor: a.liquidoVendedorMinor, taxaBps: a.taxaBps,
              criadaEm: a.criadaEm, travadaAte: a.travadaAte, itemId: it.itemId, nome: it.nome, quantidade: it.quantidade || 1, refino: it.refino || 0,
              cartas: it.cartas, slots: it.slots, opcoes: it.opcoes, categoria: it.categoria, tipo: it.tipo, raridade: it.raridade, icone: it.icone });
          }
        } catch (e) { if (String(e.message).includes('Sessão')) throw e; complete = false; status('Aviso: não li anúncios ' + st + ' (' + e.message + ')'); }
      }
    } else { complete = false; status('Aviso: não achei a lista dos seus anúncios (abra Mercado > Gerenciar).'); }
    let events = [];
    if (S.tpl.hist) { try { events = ((await api(S.tpl.hist)).eventos || []); } catch (e) { if (String(e.message).includes('Sessão')) throw e; status('Aviso: histórico falhou (' + e.message + ')'); } }
    send('mine', { acct: S.charId, at: Date.now(), listings, events, counts, complete });
    summary.listings = listings.length; summary.events = events.length;
    status(`Seus anúncios: ${listings.filter((l) => l.status === 'ATIVA').length} ativos, ${events.length} eventos no histórico.`);

    /* ---------- 3. order books: my active items first, then watchlist/sold ---------- */
    const targets = new Map(); // 'id|refino' -> {itemId, refino}
    for (const l of listings) if (l.status === 'ATIVA' && l.itemId) targets.set(l.itemId + '|' + l.refino, { itemId: l.itemId, refino: l.refino });
    for (const id of plan.deepIds || []) if (![...targets.values()].some((t) => t.itemId === id)) targets.set(id + '|0', { itemId: id, refino: 0 });
    const detailUrl = (id, refino) => {
      const u = S.tpl.detail ? new URL(S.tpl.detail.replace(/\/item\/\d+\/variacao/, '/item/' + id + '/variacao')) : new URL(API + 'rmt/mercado/item/' + id + '/variacao?moeda=ZENY');
      if (refino || u.searchParams.has('refino')) u.searchParams.set('refino', refino || 0);
      return u;
    };
    const slimA = (a, especial) => ({ id: a.id, precoMinor: a.precoMinor, qtd: (a.item && a.item.quantidade) || 1, refino: (a.item && a.item.refino) || 0,
      cartas: a.item && a.item.cartas, opcoes: a.item && a.item.opcoes, criadaEm: a.criadaEm, minha: !!a.minha, status: a.status, especial });
    const list = []; let n = 0;
    for (const t of targets.values()) {
      n++;
      try {
        // Summary: plain stock per refine ("variacoes") + every listing with cards/runes ("especiais").
        const sum = await api(API + 'rmt/mercado/item/' + t.itemId + '?moeda=ZENY');
        // Order book + 30-day history for the plain (no rune) variant at this refine.
        const d = await api(detailUrl(t.itemId, t.refino));
        list.push({ itemId: t.itemId, refino: t.refino, at: Date.now(), data: {
          ficha: d.ficha, historico: d.historico, vendedores: d.vendedores, compradores: d.compradores, variacoes: sum.variacoes, resumo: sum.resumo,
          anuncios: (d.anuncios || []).map((a) => slimA(a, false)).concat((sum.especiais || []).map((a) => slimA(a, true))) } });
      } catch (e) { if (String(e.message).includes('Sessão')) throw e; status('Aviso: item ' + t.itemId + ' falhou (' + e.message + ')'); }
      if (n % 10 === 0) status(`Detalhes: ${n}/${targets.size}`);
      if (list.length >= 20) send('details', { list: list.splice(0) });
    }
    if (list.length) send('details', { list });
    summary.details = n;
    status(`Detalhes: ${n} itens.`);

    const GEAR = new Set(['armas', 'armaduras', 'acessorios']);
    const slimE = (a) => ({ id: a.id, precoMinor: a.precoMinor, qtd: (a.item && a.item.quantidade) || 1,
      refino: (a.item && a.item.refino) || 0, cartas: a.item && a.item.cartas, opcoes: a.item && a.item.opcoes, criadaEm: a.criadaEm });

    /* ---------- 4. rune study: every runed/carded listing of every equipment item (once a day) ---------- */
    if (plan.runeStudy) {
      const gear = [...items.values()].filter((g) => g.moeda === 'ZENY' && ['armas', 'armaduras', 'acessorios'].includes(g.categoria) && g.anuncios > 0);
      status(`Estudo de runas: ${gear.length} equipamentos (≈${Math.ceil(gear.length * delay / 60000)} min)…`);
      send('runes-start', { at: Date.now(), total: gear.length });
      let chunk = [], done = 0;
      for (const g of gear) {
        try {
          const sum = await api(API + 'rmt/mercado/item/' + g.itemId + '?moeda=ZENY');
          const esp = (sum.especiais || []).filter((a) => !a.minha).map(slimE);
          S.study.set(g.itemId, new Map(esp.map((x) => [x.id, x])));
          chunk.push({ itemId: g.itemId, resumo: sum.resumo, variacoes: sum.variacoes, especiais: esp });
        } catch (e) { if (String(e.message).includes('Sessão')) throw e; }
        done++;
        if (chunk.length >= 40) { send('runes-chunk', { items: chunk.splice(0) }); status(`Estudo de runas: ${done}/${gear.length}`); }
      }
      if (chunk.length) send('runes-chunk', { items: chunk });
      send('runes-done', { at: Date.now() });
      summary.runeItems = done;
      status(`Estudo de runas: ${done} itens.`);
    }

    /* ---------- 5. mail (optional: clicks through the Correio window) ---------- */
    if (plan.scanMail) {
      let cr = null;
      try { cr = await openCorreio(); } catch (e) {}
      if (!cr || !cr.querySelector('.co-window.is-open')) status('Correio: não consegui abrir a janela, pulei.');
      else {
        await expandMailGroups(cr);
        const mails = []; let prev = '';
        const lis = [...cr.querySelectorAll('li.co-item')];
        for (const li of lis) {
          check();
          li.click();
          const t0 = Date.now(); let body = '';
          while (Date.now() - t0 < 4000) {
            await sleep(150);
            body = (cr.querySelector('.co-msg-corpo') || {}).innerText || '';
            if (body && !/Carregando/.test(body) && (body !== prev || Date.now() - t0 > 900)) break;
          }
          prev = body;
          const g = (s) => ((cr.querySelector(s) || {}).innerText || '').trim();
          mails.push({ id: li.dataset.id, grupo: (li.closest('li.co-grupo') || { dataset: {} }).dataset.grupo || null, titulo: g('.co-msg-titulo'), remetente: g('.co-msg-remetente').replace(/^de\s+/, ''), corpo: body.trim(), zenyAnexo: g('.co-anexo-zeny-valor') });
        }
        send('mails', { at: Date.now(), mails });
        summary.mails = mails.length;
        status(`Correio: ${mails.length} mensagens lidas.`);
        closeWin('correio');
      }
    }

    send('done', summary);
    S.work.delete('sync');
    status('Pronto ✔');

    /* ---------- 6. watch mode: detect individual sales (price + runes) while the game stays open ----------
       Every few minutes: re-read the market list. For each item whose last sale or trade count changed,
       re-read its runed listings; the listing that vanished at the last-sale price is the one that sold. */
    if (!(plan.watchMin > 0)) { S.ui.setState('ok'); setTimeout(() => box.remove(), 8000); return; }
    S.watching = true;
    const snap = (m) => new Map([...m.values()].map((g) => [g.itemId, { em: g.ultimaVenda && g.ultimaVenda.em, neg: g.negociacoes }]));
    let prev = snap(items), lastAt = Date.now(), cycles = 0, found = 0, matched = 0;
    status(`Vigia ligada: relê o mercado a cada ~${plan.watchMin} min (mais devagar de madrugada) para registrar cada venda. Deixe esta aba e a do painel abertas; "Fechar" para parar.`);
    let lastFull = Date.now();
    while (!cancelled && !linkGone() && S.gen === myGen) {
      // jittered period; twice as long in the quiet hours (05–12 UTC = 02–09 in Brazil)
      const hU = new Date().getUTCHours(), period = plan.watchMin * 60000 * (hU >= 5 && hU < 12 ? 2 : 1) * rnd(0.8, 1.2);
      S.nextAt = Date.now() + period; S.ui.next(period);
      // wait by the clock, not by counting naps: even if the browser delays a nap, the cycle runs as soon as it is due
      while (Date.now() < S.nextAt && !cancelled && !linkGone() && S.gen === myGen) await sleep(Math.min(5000, Math.max(50, S.nextAt - Date.now())));
      if (cancelled || linkGone() || S.gen !== myGen) break;
      S.work.add('watch');
      const cur = new Map();
      // most cycles read only the busiest items ("Mais negociados", until sales thin out); a full pass twice a day
      const full = Date.now() - lastFull > 12 * 36e5;
      try {
        let thin = 0;
        for (let p = 1; p <= 400; p++) {
          const j = await api(listUrl(p, usePer, useTpl, full ? 'menor-preco' : 'volume'), 'watch');
          const g = j.grupos || [];
          g.forEach((x) => cur.set(x.itemId + '|' + (x.moeda || 'ZENY'), slimG(x)));
          if (!g.length || p >= Math.ceil((j.total || 0) / (j.porPagina || usePer))) break;
          if (!full) { thin = g.every((x) => (x.vendas7Dias || 0) < 3) ? thin + 1 : 0; if (thin >= 2 || p >= 16) break; }
        }
        if (full) lastFull = Date.now();
      } catch (e) { S.work.delete('watch'); if (/cancelado/.test(String(e.message))) break; continue; }
      const changed = [...cur.values()].filter((g) => g.moeda === 'ZENY' && prev.has(g.itemId) &&
        (((g.ultimaVenda && g.ultimaVenda.em) || null) !== (prev.get(g.itemId).em || null) || (g.negociacoes || 0) !== (prev.get(g.itemId).neg || 0)));
      const sales = []; let rereads = 0;
      for (const g of changed) {
        const p = prev.get(g.itemId);
        const sale = { itemId: g.itemId, nome: g.nome, categoria: g.categoria, tipo: g.tipo, at: (g.ultimaVenda && g.ultimaVenda.em) || Date.now(),
          unit: g.ultimaVenda && g.ultimaVenda.unitarioMinor, count: Math.max(1, (g.negociacoes || 0) - (p.neg || 0)), from: lastAt, to: Date.now() };
        // only sales worth knowing the runes of (80% of gear sales are 50k+), at most 60 re-reads a cycle
        if (GEAR.has(g.categoria) && (sale.unit || 0) >= 50000 && rereads++ < 60) {
          try {
            const sum = await api(API + 'rmt/mercado/item/' + g.itemId + '?moeda=ZENY', 'watch');
            const fresh = new Map((sum.especiais || []).filter((a) => !a.minha).map(slimE).map((x) => [x.id, x]));
            const old = S.study.get(g.itemId);
            if (old) {
              const gone = [...old.values()].filter((l) => !fresh.has(l.id));
              const m = sale.unit != null && gone.find((l) => Math.abs(l.precoMinor / l.qtd - sale.unit) <= Math.max(1, sale.unit * 0.002));
              if (m) { sale.listing = m; matched++; }
              sale.vanished = gone.length;
              sale.vanishedList = gone.slice(0, 20);
            }
            S.study.set(g.itemId, fresh);
          } catch (e) { if (String(e.message).includes('Sessão')) throw e; }
        }
        sales.push(sale);
      }
      found += sales.length; cycles++;
      S.work.delete('watch'); S.watchLast = { at: Date.now(), sales: sales.length, matched: sales.filter((x) => x.listing).length };
      send('tape', { at: Date.now(), from: lastAt, sales, items: changed });
      for (const [k, v] of snap(cur)) prev.set(k, v);   // partial passes: keep what this cycle did not read
      lastAt = Date.now();
      say(`Vigia ${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}: ${sales.length} itens venderam neste ciclo · total ${found}, ${matched} com runas identificadas.`);
    }
    if (S.gen === myGen) { S.watching = false; status('Vigia parada.'); S.ui.setState('err'); }   // a newer run owns the overlay now
  } catch (e) {
    status('Erro: ' + (e && e.message ? e.message : e));
    send('error', { message: String(e && e.message ? e.message : e) });
  } finally {
    if (S.gen === myGen) { S.running = false; S.work.delete('sync'); }
  }
})();
