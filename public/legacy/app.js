/* RCI Market Tracker dashboard */
(() => {
  'use strict';
  const GAME_ORIGIN = 'https://play.roclassicidle.com.br';
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const z = (v) => (v == null || isNaN(v) ? '–' : Math.round(v).toLocaleString('pt-BR'));
  const zs = (v) => (v == null || isNaN(v) ? '–' : Charts.short(v));
  const pct = (v, plus = true) => (v == null || !isFinite(v) ? '–' : (plus && v > 0 ? '+' : '') + Math.round(v * 100) + '%');
  const DAY = 864e5;
  const dt = (t) => (t ? new Date(t).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '–');
  const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const dur = (ms) => {
    if (ms == null || !isFinite(ms) || ms < 0) return '–';
    const h = ms / 36e5;
    if (h < 1) return Math.max(1, Math.round(ms / 6e4)) + ' min';
    if (h < 48) return Math.round(h) + ' h';
    return (h / 24).toFixed(1).replace('.0', '') + ' d';
  };
  const ago = (t) => (t ? dur(Date.now() - t) + ' atrás' : 'nunca');
  const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

  let S = null;            // server state
  let byId = new Map();    // itemId -> market row (ZENY)
  const ui = { market: { q: '', cat: '', offers: true, fav: false, deals: false, sort: 'vendas7Dias', asc: false, page: 0 }, salesDays: 30 };

  async function api(path, body) {
    const r = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
    if (!r.ok) throw new Error(path + ' → HTTP ' + r.status);
    return r.json();
  }

  async function load() {
    S = await api('/api/state');
    byId = new Map();
    for (const it of S.items) if (it.moeda === 'ZENY' || !byId.has(it.itemId)) byId.set(it.itemId, it);
    const last = S.syncs.at(-1)?.at || S.scans.at(-1)?.at;
    $('#lastsync').innerHTML = last ? `Último sync: <b>${dt(last)}</b> <span class="muted">(${ago(last)})</span>` + (Date.now() - last > 30 * 36e5 ? ' · <span class="chip warn">sincronize hoje</span>' : '') : '<span class="chip warn">Nenhum sync ainda</span>';
    render();
  }

  /* ---------------- analysis ---------------- */
  const icon = (u) => (u ? `<img src="${esc(u)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<img alt="">');
  function cardsText(c) {
    if (!Array.isArray(c) || !c.length) return '';
    const names = c.map((x) => (x && typeof x === 'object' ? x.nome || x.name || (x.itemId ? '#' + x.itemId : '') : x ? '#' + x : '')).filter(Boolean);
    return names.length ? '[' + names.join(', ') + ']' : '';
  }
  const sameCards = (a, b) => JSON.stringify((a || []).filter(Boolean)) === JSON.stringify((b || []).filter(Boolean));
  const unitOf = (a) => a.precoMinor / Math.max(1, a.qtd ?? a.quantidade ?? 1);
  // Rune/option stat type without its number: "Velocidade de ataque +3%" -> "velocidade de ataque"
  const optType = (o) => String((o && (o.texto || o.nome)) || o || '').replace(/[+\-−]?\s*\d+([.,]\d+)?\s*%?/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const optKey = (opcoes) => (opcoes || []).map(optType).filter(Boolean).sort().join(' | ');
  const optVal = (o) => { const m = String((o && (o.texto || o.nome)) || o || '').match(/(\d+(?:[.,]\d+)?)/); return m ? Number(m[1].replace(',', '.')) : 0; };
  // true when `a` has the same rune stat types as `mine`, each at least as strong (magnitude, so "-6% custo" beats "-3%")
  const atLeastAsGood = (a, mine) => {
    if (optKey(a) !== optKey(mine)) return false;
    const best = (list) => { const m = {}; for (const o of list || []) { const t = optType(o); m[t] = Math.max(m[t] || 0, optVal(o)); } return m; };
    const x = best(a), y = best(mine);
    return Object.keys(y).every((k) => (x[k] || 0) >= y[k]);
  };
  const optText = (opcoes) => (opcoes || []).map((o) => (o && (o.texto || o.nome)) || '').filter(Boolean).join(', ');
  const hasExtras = (x) => (x.opcoes && x.opcoes.length) || (x.cartas && x.cartas.filter(Boolean).length);

  /* How one of my active listings compares with the rest of the market for the same item.
     pool     = every other active listing of the same item and refine (plain stock + runed "especiais")
     similar  = same refine, same cards, same rune stat types with equal or stronger values  */
  function analyzeListing(L) {
    const myUnit = L.precoMinor / Math.max(1, L.quantidade || 1);
    const det = S.details[`${L.itemId}|${L.refino || 0}`] || null;
    const row = byId.get(L.itemId);
    const out = { L, myUnit, det, row, avg7: row?.media7DiasMinor ?? null, vendas7d: row?.vendas7Dias ?? null, last: det?.ficha?.ultimoPrecoMinor ?? null, age: Date.now() - (L.criadaEm || L.firstSeen) };
    if (!det) { out.state = 'nodata'; return out; }
    const ref = L.refino || 0;
    const bought = new Set((S.trades || []).map((t) => t.listingId));
    let pool = (det.anuncios || []).filter((a) => !a.minha && a.id !== L.id && !bought.has(a.id) && (a.status || 'ATIVA') === 'ATIVA' && (a.refino || 0) === ref);
    if (!pool.length && det.vendedores?.length && !hasExtras(L)) pool = det.vendedores.map((v) => ({ precoMinor: v.precoUnitarioMinor * v.quantidade, qtd: v.quantidade }));
    const similar = pool.filter((a) => sameCards(a.cartas, L.cartas) && atLeastAsGood(a.opcoes, L.opcoes));
    const plain = pool.filter((a) => !hasExtras(a));
    const runed = pool.filter((a) => hasExtras(a));
    const minU = (arr) => (arr.length ? Math.min(...arr.map(unitOf)) : null);
    out.competitors = pool.length;
    out.similarCount = similar.length;
    out.lowestOther = minU(pool);
    out.lowestPlain = minU(plain);
    out.lowestRuned = minU(runed);
    out.lowestSimilar = minU(similar);
    out.cheaper = similar.filter((a) => unitOf(a) < myUnit);
    out.rank = out.cheaper.length + 1;
    out.vsAvg = out.avg7 ? (myUnit - out.avg7) / out.avg7 : null;
    out.gap = out.lowestSimilar ? (myUnit - out.lowestSimilar) / out.lowestSimilar : null;
    out.state = out.lowestSimilar == null ? 'alone' : myUnit <= out.lowestSimilar ? 'best' : 'undercut';
    out.suggest = out.state === 'undercut' && out.lowestSimilar > 1 ? Math.max(1, Math.floor(out.lowestSimilar) - 1) : null;
    return out;
  }
  /* ---------------- pricing engine ----------------
     Sell-rate model for one listing:  h(p) = h0 · (p / F)^(-k)   sales per day
       F  = fair price (rune model for gear, 7-day average / last trade for stackables)
       h0 = item sales per day / number of active listings (chance per day at fair price)
       k  = price sensitivity (calibrated from vanished listings once enough studies exist; 2.5 until then)
     A cheaper similar listing takes most buyers first, so above its price h is cut to 30%.
     P(sell within H days) = 1 − e^(−h·H).
     Value = 95% · p · P  +  (1 − P) · hold · 95% · F      (if it doesn't sell you keep it, worth `hold` of fair value)
     Suggested price = the highest p that still sells within H days with the target chance q (default 70%),
     never below 60% of fair value. The simulator also shows the p that maximises Value. */
  const FEE = 0.95;
  const patience = () => Number(localStorage.rciPatience || 7);
  const holdPref = () => Number(localStorage.rciHold || 0.8);
  const targetP = () => Number(localStorage.rciTarget || 0.7);
  function niceDown(p) {
    if (p < 100) return Math.max(1, Math.floor(p));
    const step = Math.pow(10, Math.floor(Math.log10(p)) - 2);
    return Math.floor(p / step) * step - (p >= 1000 ? 1 : 0);
  }
  function targetPrice(pts, F, q) {
    const ok = pts.filter((x) => x.P >= q);
    let t = ok.length ? ok.reduce((a, b) => (b.p > a.p ? b : a)) : null;
    const floor = pts.reduce((a, b) => (Math.abs(b.p - 0.6 * F) < Math.abs(a.p - 0.6 * F) ? b : a));
    if (!t || t.p < floor.p) t = { ...floor, floored: true };
    return t;
  }
  function simCurve({ F, h0, k, H, S, comp = 0.3, hold = 0.8, q = targetP() }) {
    k = Math.max(1.2, k || 2.5);
    const lo = Math.max(1, Math.min(F, S || F) * 0.3), hi = F * 4;
    const pts = [];
    for (let i = 0; i <= 120; i++) {
      const p = lo * Math.pow(hi / lo, i / 120);
      let h = h0 * Math.pow(p / F, -k);
      if (S != null && p > S) h *= comp;
      const P = 1 - Math.exp(-h * H);
      pts.push({ p, h, P, days: 1 / h, ev: FEE * p * P + (1 - P) * hold * FEE * F, sold: FEE * p * P });
    }
    const best = pts.reduce((a, b) => (b.ev > a.ev ? b : a));
    return { pts, best, k, target: targetPrice(pts, F, q) };
  }
  const evalAt = ({ F, h0, k, H, S, comp = 0.3, hold = 0.8 }, p) => { k = Math.max(1.2, k || 2.5); let h = h0 * Math.pow(p / F, -k); if (S != null && p > S) h *= comp; const P = 1 - Math.exp(-h * H); return { p, h, P, days: 1 / h, ev: FEE * p * P + (1 - P) * hold * FEE * F, sold: FEE * p * P }; };

  function pricingInputs(a) {
    const fm = S.fair?.[a.L.id];
    const row = a.row || {};
    const h0 = Math.max(0.002, (row.vendas7Dias || 0) / 7 / Math.max(1, row.anuncios || 1));
    const gear = !!fm;
    const F = gear ? fm.value : (a.avg7 || a.last || a.lowestOther || a.myUnit);
    // competition: cheapest similar copy of the same item, or a comparable item of the same slot (base-adjusted)
    const sub = fm?.subs?.find((x) => !x.sameItem);
    const comp = [gear ? a.lowestSimilar : a.lowestOther, sub?.adj].filter((x) => x != null);
    return { F, h0, k: S.sim?.k || 2.5, H: patience(), hold: holdPref(), S: comp.length ? Math.min(...comp) : null, gear, fm, sub };
  }
  function suggest(a) {
    const inp = pricingInputs(a);
    if (!inp.F) return null;
    const c = simCurve(inp);
    const price = niceDown(c.target.p);
    const now = evalAt(inp, a.myUnit), at = evalAt(inp, price);
    return { price, now, at, inp, floored: !!c.target.floored };
  }

  function stateChip(a) {
    if (a.state === 'nodata') return '<span class="chip">sem dados</span>';
    if (a.state === 'alone') return `<span class="chip good" title="Nenhum outro anúncio com o mesmo refino e as mesmas runas">◆ único similar</span>`;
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
      return { e, l, nome, at: e.em, net: e.valorMinor, gross, fee: gross != null ? gross - e.valorMinor : null, qty: l?.quantidade || 1,
        unit: gross != null ? gross / (l?.quantidade || 1) : null, tts: l?.criadaEm ? e.em - l.criadaEm : null, avg7: row?.media7DiasMinor ?? null, icone: l?.icone || row?.icone, itemId: l?.itemId ?? row?.itemId };
    }).sort((a, b) => b.at - a.at);
  }

  /* ---------------- views ---------------- */
  function render() {
    renderOverview(); renderMine(); renderSales(); renderMarket(); renderSetup();
    if ($('#view-lab').classList.contains('on')) renderLab();
  }

  function renderOverview() {
    const v = $('#ov-main');
    if (!S.scans.length && !S.listings.length) {
      v.innerHTML = `<div class="card"><h2>Bem-vindo</h2><p>Ainda não há dados. Vá em <a href="#" data-go="setup">Sync &amp; config</a>, instale o botão <b>RCI Sync</b> na barra de favoritos e clique nele com o jogo aberto.</p></div>`;
      return;
    }
    const sales = salesRows();
    const now = Date.now();
    const sum = (arr, f) => arr.reduce((s, x) => s + (f(x) || 0), 0);
    const in7 = sales.filter((s) => now - s.at < 7 * DAY), in30 = sales.filter((s) => now - s.at < 30 * DAY);
    const active = S.listings.filter((l) => l.status === 'ATIVA').map(analyzeListing);
    const under = active.filter((a) => a.state === 'undercut');
    const tts = median(sales.map((s) => s.tts).filter((x) => x != null));
    v.innerHTML = `
      <div class="tiles">
        <div class="tile"><div class="k">Líquido 7 dias</div><div class="v">${z(sum(in7, (s) => s.net))}</div><div class="s">${in7.length} vendas</div></div>
        <div class="tile"><div class="k">Líquido 30 dias</div><div class="v">${z(sum(in30, (s) => s.net))}</div><div class="s">${in30.length} vendas · taxa ${z(sum(in30, (s) => s.fee))}</div></div>
        <div class="tile"><div class="k">Anúncios ativos</div><div class="v">${active.length}</div><div class="s">valor ${zs(sum(active, (a) => a.L.precoMinor))} zeny</div></div>
        <div class="tile"><div class="k">Superados por alguém</div><div class="v ${under.length ? 'down' : ''}">${under.length}</div><div class="s">de ${active.length} ativos</div></div>
        <div class="tile"><div class="k">Tempo mediano p/ vender</div><div class="v">${dur(tts)}</div><div class="s">${sales.length} vendas no histórico</div></div>
        <div class="tile"><div class="k">Mercado</div><div class="v">${S.items.length.toLocaleString('pt-BR')}</div><div class="s">itens · ${S.scans.length} scans</div></div>
      </div>
      <div class="grid2">
        <div class="card"><h3 style="margin-top:0">Líquido por dia (30 dias)</h3><div id="ov-chart"></div></div>
        <div class="card"><h3 style="margin-top:0">Precisa de atenção</h3>${attentionTable(under, active)}</div>
      </div>`;
    Charts.bars($('#ov-chart'), dailySeries(sales, 30));
  }
  function attentionTable(under, active) {
    const stale = active.filter((a) => a.state !== 'undercut' && a.age > 3 * DAY && a.vsAvg != null && a.vsAvg > 0.25);
    const rows = [...under.sort((a, b) => (b.gap || 0) - (a.gap || 0)), ...stale].slice(0, 10);
    if (!rows.length) return '<div class="empty">Tudo certo: nenhum anúncio superado.</div>';
    return `<table><thead><tr><th>Item</th><th class="num">Seu preço</th><th class="num">Menor outro</th><th class="num">Sugestão</th><th></th></tr></thead><tbody>
      ${rows.map((a) => `<tr class="click" data-item="${a.L.itemId}"><td>${itemCell(a.L.nome, a.L.icone, a.L)}</td><td class="num">${z(a.myUnit)}</td><td class="num">${z(a.lowestSimilar ?? a.lowestOther)}</td><td class="num">${(() => { const sg = suggest(a); return sg ? z(sg.price) : '–'; })()}</td><td>${a.state === 'undercut' ? stateChip(a) : '<span class="chip warn">parado, acima da média</span>'}</td></tr>`).join('')}
    </tbody></table>`;
  }
  function dailySeries(sales, days) {
    const map = new Map();
    for (let i = days - 1; i >= 0; i--) map.set(dayKey(Date.now() - i * DAY), { net: 0, n: 0 });
    for (const s of sales) { const k = dayKey(s.at); if (map.has(k)) { const d = map.get(k); d.net += s.net || 0; d.n++; } }
    return [...map].map(([k, d]) => ({ label: k.slice(8, 10) + '/' + k.slice(5, 7), v: d.net, tip: `<b>${k.slice(8, 10)}/${k.slice(5, 7)}</b><br>${z(d.net)} zeny líquido<br><span class="muted">${d.n} venda(s)</span>` }));
  }
  function itemCell(nome, ic, L) {
    const sub = [];
    if (L && L.refino) sub.push('+' + L.refino);
    if (L && L.quantidade > 1) sub.push('x' + L.quantidade);
    const c = L && cardsText(L.cartas); if (c) sub.push(esc(c));
    const o = L && optText(L.opcoes); if (o) sub.push(esc(o));
    return `<div class="item">${icon(ic)}<div><div>${esc(nome)}</div>${sub.length ? `<div class="sub">${sub.join(' · ')}</div>` : ''}</div></div>`;
  }

  function renderMine() { renderMineInner(); bindQueue($('#view-mine')); }
  function renderMineInner() {
    const v = $('#view-mine');
    const nudges = new Set((S.queue || []).filter((q) => q.action === 'cleanup').map((q) => q.id));
    const active = S.listings.filter((l) => l.status === 'ATIVA' && !nudges.has(l.id)).map(analyzeListing);
    const H = patience();
    const rows = active.map((a) => ({ a, s: suggest(a), q: (S.queue || []).find((q) => q.id === a.L.id) }))
      .sort((x, y) => ({ undercut: 0, nodata: 1, best: 2, alone: 3 }[x.a.state] - { undercut: 0, nodata: 1, best: 2, alone: 3 }[y.a.state]) || ((y.s ? y.s.at.ev - y.s.now.ev : 0) - (x.s ? x.s.at.ev - x.s.now.ev : 0)));
    const locked = (L) => L.travadaAte && L.travadaAte > Date.now();
    const sel = ui.sell || (ui.sell = new Set());
    for (const id of [...sel]) if (!active.some((a) => a.L.id === id)) sel.delete(id);
    const under = active.filter((a) => a.state === 'undercut').length;
    const evNow = rows.reduce((t, x) => t + (x.s ? x.s.now.ev : 0), 0), evSug = rows.reduce((t, x) => t + (x.s ? x.s.at.ev : 0), 0);
    const link = gameLink();
    const fairCell = (x) => {
      if (!x.s) return '–';
      const f = x.s.inp.fm;
      const why = !f ? '<div class="small muted">média 7d</div>' : f.bySubstitute ? `<div class="small muted" title="um comprador pode levar ${esc(f.bySubstitute.nome)} com runas iguais ou melhores">limite: ${esc(f.bySubstitute.nome)}</div>`
        : f.bySales ? '<div class="small muted" title="limitado pelas vendas reais do item">limite: vendas reais</div>' : `<div class="small muted">confiança ${f.confidence}</div>`;
      return `${z(x.s.inp.F)}${why}`;
    };
    const actionCell = (x) => {
      if (!x.q) return locked(x.a.L) ? `<span class="small muted" title="regra do jogo: 1h depois de anunciar">travado até ${new Date(x.a.L.travadaAte).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</span>` : '';
      const last = (x.q.log || []).at(-1);
      return `<span class="chip ${x.q.status === 'erro' ? 'bad' : /relistado|retirado|vendido|anunciado|limpo/.test(x.q.status) ? 'good' : 'warn'}" title="${esc(last ? (last.error || last.lines.join(' · ')) : '')}">${esc(x.q.status)}</span>`;
    };
    v.innerHTML = `
      <div class="toolbar"><h2 style="margin:0">Vender</h2><span class="grow"></span>
        <span class="muted small">Sugerido = vender em até</span>
        ${[3, 7, 14, 30].map((d) => `<button class="ghost ${d === H ? 'btn primary' : ''}" data-pat="${d}">${d} dias</button>`).join('')}
        <span class="muted small" style="margin-left:6px">com chance de</span>
        ${[0.5, 0.7, 0.9].map((q) => `<button class="ghost ${q === targetP() ? 'btn primary' : ''}" data-target="${q}">${q * 100}%</button>`).join('')}</div>
      <div class="stat-row"><span><b>${active.length}</b> anúncios ativos</span><span><b class="${under ? 'down' : ''}">${under}</b> com similar mais barato</span>
        <span>valor esperado em ${H}d: <b>${zs(evNow)}</b> agora → <b>${zs(evSug)}</b> com os sugeridos</span>
        <span title="${esc(`k = ${(S.sim?.k || 2.5).toFixed(1)}; nível ×${(S.sim?.level?.factor || 1).toFixed(2)} pelas suas ${S.sim?.level?.sold || 0} vendas com runas`)}">modelo: ×${(S.sim?.level?.factor || 1).toFixed(2)} pelas suas vendas</span></div>
      <div class="batchbar">
        <label class="chk"><input type="checkbox" id="sel-all" ${sel.size && sel.size === active.filter((a) => !locked(a.L)).length ? 'checked' : ''}> todos</label>
        <span><b>${sel.size}</b> selecionado(s)</span>
        <button class="btn primary" id="b-reprice" ${sel.size && link ? '' : 'disabled'}>Reprecificar para o preço da coluna “Novo preço”</button>
        <button class="btn" id="b-pull" ${sel.size && link ? '' : 'disabled'}>Retirar do mercado</button>
        <span class="grow"></span>
        ${link ? '<button class="ghost small" id="q-refresh" title="lê seus anúncios agora pela aba do jogo">atualizar meus anúncios</button> <span class="chip good">ligado ao jogo</span>' : '<span class="chip warn" title="Abra este painel pelo botão RCI Sync na aba do jogo">sem ligação com o jogo</span>'}
      </div>
      <div class="card" style="overflow:auto">${rows.length ? `<table><thead><tr><th></th><th>Item</th><th class="num">Seu preço</th><th class="num" title="preço competitivo estimado para este item com estas runas">Valor justo</th>
        <th>Concorrência</th><th class="num">Novo preço</th><th class="num">Chance em ${H}d</th><th>Ação</th><th></th></tr></thead><tbody>
        ${rows.map((x) => `<tr class="${sel.has(x.a.L.id) ? 'sel' : ''}">
          <td><input type="checkbox" data-sel="${esc(x.a.L.id)}" ${sel.has(x.a.L.id) ? 'checked' : ''} ${locked(x.a.L) ? 'disabled title="travado (1h após anunciar)"' : ''}></td>
          <td class="click" data-item="${x.a.L.itemId}">${itemCell(x.a.L.nome, x.a.L.icone, x.a.L)}</td>
          <td class="num">${z(x.a.myUnit)}</td>
          <td class="num">${fairCell(x)}</td>
          <td>${stateChip(x.a)}${x.s && x.s.inp.S != null ? `<div class="small muted">mais barato: ${z(x.s.inp.S)}</div>` : ''}</td>
          <td class="num"><input class="price-in" type="number" min="1" step="1" data-newprice="${esc(x.a.L.id)}" value="${x.q && x.q.toPrice ? x.q.toPrice : x.s ? x.s.price : Math.round(x.a.myUnit)}">
            ${x.s ? `<div class="small ${x.s.price < x.a.myUnit ? 'down' : 'up'}">${pct((x.s.price - x.a.myUnit) / x.a.myUnit)}${x.s.floored ? ' · lento' : ''}</div>` : ''}</td>
          <td class="num">${x.s ? `${pct(x.s.now.P, false)} → <b>${pct(x.s.at.P, false)}</b>` : '–'}</td>
          <td>${actionCell(x)}</td>
          <td><button class="ghost small" data-sim="${esc(x.a.L.id)}" title="ver a curva preço × chance">curva</button></td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">Sem anúncios ativos.</div>'}</div>
      <details ${(S.queue || []).some((q) => /executando|aguardando|limpeza agendada/.test(q.status)) ? 'open' : ''}><summary class="muted small">Histórico de ações e limpezas (${(S.queue || []).length})</summary>${queueCard()}</details>`;
    // selection + batch
    v.querySelectorAll('[data-sel]').forEach((cb) => (cb.onchange = () => { cb.checked ? sel.add(cb.dataset.sel) : sel.delete(cb.dataset.sel); renderMine(); }));
    $('#sel-all', v) && ($('#sel-all', v).onchange = (e) => { sel.clear(); if (e.target.checked) active.filter((a) => !locked(a.L)).forEach((a) => sel.add(a.L.id)); renderMine(); });
    v.querySelectorAll('[data-newprice]').forEach((i) => (i.onchange = () => { const q = (S.queue || []).find((x) => x.id === i.dataset.newprice); if (q) saveQueue('update', { id: q.id, toPrice: Math.max(1, Math.round(+i.value || 0)) }).catch(() => {}); }));
    const priceOf = (id) => Math.max(1, Math.round(+(v.querySelector(`[data-newprice="${CSS.escape(id)}"]`)?.value || 0)));
    $('#b-reprice', v) && ($('#b-reprice', v).onclick = () => runBatch([...sel], 'reprice', priceOf));
    $('#b-pull', v) && ($('#b-pull', v).onclick = () => runBatch([...sel], 'pull', priceOf));
  }

  /* Batch: one confirmation for the whole selection, then one listing at a time (the game tab runs one command at once). */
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
      renderMine();
      for (const l of L) {
        const q = (S.queue || []).find((x) => x.id === l.id);
        if (q) await runQueueItem(q, false, { noConfirm: true, noRefresh: true });
        ui.sell.delete(l.id);
      }
      await refreshMine();
    } finally { batchRunning = false; renderMine(); }
  }

  function renderSales() {
    const v = $('#view-sales');
    const sales = salesRows();
    const soldList = `      <h2>Como seus itens venderam</h2>
      <div class="card" style="overflow:auto">${sales.length ? `<table><thead><tr><th>Vendido em</th><th>Item</th><th class="num">Preço</th><th class="num">Líquido</th><th class="num">Preço un.</th><th class="num">Média 7d hoje</th><th class="num">vs média</th><th class="num">Tempo p/ vender</th></tr></thead><tbody>
        ${sales.slice(0, 60).map((s) => `<tr class="click" data-item="${s.itemId ?? ''}"><td>${dt(s.at)}</td><td>${itemCell(s.nome, s.icone, s.l)}</td><td class="num">${z(s.gross)}</td><td class="num">${z(s.net)}</td>
          <td class="num">${z(s.unit)}</td><td class="num">${z(s.avg7)}</td><td class="num">${s.unit && s.avg7 ? pct((s.unit - s.avg7) / s.avg7) : '–'}</td><td class="num">${dur(s.tts)}</td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">Sem vendas no histórico ainda.</div>'}</div>`;
    const days = ui.salesDays;
    const inRange = sales.filter((s) => Date.now() - s.at < days * DAY);
    const by = new Map();
    for (const s of inRange) {
      const k = s.itemId ?? s.nome;
      const g = by.get(k) || { nome: s.nome, icone: s.icone, itemId: s.itemId, n: 0, qty: 0, gross: 0, net: 0, tts: [] };
      g.n++; g.qty += s.qty; g.gross += s.gross || 0; g.net += s.net || 0; if (s.tts != null) g.tts.push(s.tts);
      by.set(k, g);
    }
    const groups = [...by.values()].sort((a, b) => b.net - a.net);
    const buys = S.events.filter((e) => e.tipo === 'COMPRA').sort((a, b) => b.em - a.em);
    const mails = S.mails.filter((m) => m.parsed && m.parsed.kind !== 'other').sort((a, b) => b.firstSeen - a.firstSeen);
    v.innerHTML = `
      <div class="toolbar"><h2 style="margin:0">Vendas</h2><span class="grow"></span>
        ${[7, 30, 90, 3650].map((d) => `<button class="ghost ${d === days ? 'btn primary' : ''}" data-days="${d}">${d === 3650 ? 'tudo' : d + ' dias'}</button>`).join('')}
        <button class="ghost" id="csv-sales">Exportar CSV</button></div>
      <div class="tiles">
        <div class="tile"><div class="k">Bruto</div><div class="v">${z(inRange.reduce((s, x) => s + (x.gross || 0), 0))}</div></div>
        <div class="tile"><div class="k">Taxas</div><div class="v">${z(inRange.reduce((s, x) => s + (x.fee || 0), 0))}</div></div>
        <div class="tile"><div class="k">Líquido</div><div class="v">${z(inRange.reduce((s, x) => s + (x.net || 0), 0))}</div></div>
        <div class="tile"><div class="k">Vendas</div><div class="v">${inRange.length}</div></div>
      </div>
      <div class="card"><h3 style="margin-top:0">Líquido por dia</h3><div id="sales-chart"></div></div>
      <div class="grid2">
        <div class="card" style="overflow:auto"><h3 style="margin-top:0">Por item</h3>${groups.length ? `<table><thead><tr><th>Item</th><th class="num">Vendas</th><th class="num">Qtd</th><th class="num">Líquido</th><th class="num">Tempo mediano</th></tr></thead><tbody>
          ${groups.map((g) => `<tr class="click" data-item="${g.itemId ?? ''}"><td>${itemCell(g.nome, g.icone)}</td><td class="num">${g.n}</td><td class="num">${g.qty}</td><td class="num">${z(g.net)}</td><td class="num">${dur(median(g.tts))}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">Nada no período.</div>'}</div>
        <div class="card" style="overflow:auto"><h3 style="margin-top:0">Suas compras</h3>${buys.length ? `<table><thead><tr><th>Quando</th><th>Resumo</th><th class="num">Valor</th></tr></thead><tbody>
          ${buys.slice(0, 40).map((e) => `<tr><td>${dt(e.em)}</td><td>${esc(e.resumo)}</td><td class="num">${z(e.valorMinor)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">Nenhuma compra registrada.</div>'}</div>
      </div>
      ${mails.length ? `<div class="card" style="overflow:auto"><h3 style="margin-top:0">Correio (lido pelo sync)</h3><table><thead><tr><th>Visto em</th><th>Tipo</th><th>Item</th><th class="num">Bruto</th><th class="num">Líquido</th></tr></thead><tbody>
        ${mails.slice(0, 80).map((m) => `<tr><td>${dt(m.firstSeen)}</td><td>${esc(m.titulo)}</td><td>${esc(m.parsed.item || '')}${m.parsed.qty > 1 ? ' x' + m.parsed.qty : ''}</td><td class="num">${z(m.parsed.gross)}</td><td class="num">${z(m.parsed.net)}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
    v.insertAdjacentHTML('beforeend', soldList);
    Charts.bars($('#sales-chart'), dailySeries(sales, Math.min(days, 120)));
    v.querySelectorAll('[data-days]').forEach((b) => (b.onclick = () => { ui.salesDays = Number(b.dataset.days); renderSales(); }));
    $('#csv-sales').onclick = () => downloadCsv('vendas.csv', ['data', 'item', 'qtd', 'bruto', 'taxa', 'liquido', 'preco_un', 'tempo_para_vender_h'],
      sales.map((s) => [new Date(s.at).toISOString(), s.nome, s.qty, s.gross ?? '', s.fee ?? '', s.net, s.unit ? Math.round(s.unit) : '', s.tts != null ? (s.tts / 36e5).toFixed(1) : '']));
  }

  function renderMarket() {
    const v = $('#view-market');
    const m = ui.market;
    const watch = S.settings.watch || {};
    const cats = [...new Set(S.items.map((i) => i.categoria).filter(Boolean))].sort();
    const prev = S.deltas || {};
    let rows = S.items.filter((i) => i.moeda === 'ZENY').map((i) => ({ ...i, disc: i.media7DiasMinor && i.menorUnitarioMinor != null ? (i.menorUnitarioMinor - i.media7DiasMinor) / i.media7DiasMinor : null, delta: prev[i.key] != null && i.menorUnitarioMinor != null ? (i.menorUnitarioMinor - prev[i.key]) / (prev[i.key] || 1) : null }));
    if (m.q) { const q = m.q.toLowerCase(); rows = rows.filter((r) => String(r.nome).toLowerCase().includes(q) || String(r.itemId) === q); }
    if (m.cat) rows = rows.filter((r) => r.categoria === m.cat);
    if (m.offers) rows = rows.filter((r) => r.anuncios > 0);
    if (m.fav) rows = rows.filter((r) => watch[r.itemId]);
    // gear averages mix runed sales, so a plain copy always looks cheap: bargains only for stackable goods
    const GEAR = new Set(['armas', 'armaduras', 'acessorios', 'visuais']);
    if (m.deals) rows = rows.filter((r) => !GEAR.has(r.categoria) && r.disc != null && r.disc <= -0.3 && (r.vendas7Dias || 0) > 0);
    const k = m.sort;
    rows.sort((a, b) => { const x = a[k], y = b[k]; if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1; return (typeof x === 'string' ? x.localeCompare(y) : x - y) * (m.asc ? 1 : -1); });
    const per = 100, pages = Math.max(1, Math.ceil(rows.length / per));
    m.page = Math.min(m.page, pages - 1);
    const shown = rows.slice(m.page * per, m.page * per + per);
    const th = (key, label, num = true) => `<th class="sort ${num ? 'num' : ''} ${m.sort === key ? 'sorted' + (m.asc ? ' asc' : '') : ''}" data-sort="${key}">${label}</th>`;
    const lastScan = S.scans.at(-1);
    v.innerHTML = `
      <div class="toolbar">
        <input class="grow" id="mq" placeholder="Buscar item ou ID…" value="${esc(m.q)}">
        <select id="mcat"><option value="">Todas as categorias</option>${cats.map((c) => `<option ${c === m.cat ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
        <label class="chk"><input type="checkbox" id="moff" ${m.offers ? 'checked' : ''}> com ofertas</label>
        <label class="chk"><input type="checkbox" id="mfav" ${m.fav ? 'checked' : ''}> só favoritos</label>
        <label class="chk" title="menor preço ≥30% abaixo da média de 7 dias, com vendas na semana (fora equipamentos, cuja média mistura itens com runa)"><input type="checkbox" id="mdeal" ${m.deals ? 'checked' : ''}> pechinchas</label>
      </div>
      <div class="muted small">${rows.length.toLocaleString('pt-BR')} itens · último scan ${lastScan ? dt(lastScan.at) + ` (${lastScan.count} de ${lastScan.total ?? '?'})` : '–'} · Δ = mudança do menor preço desde o scan anterior</div>
      <div class="card" style="overflow:auto"><table><thead><tr><th></th>${th('nome', 'Item', false)}${th('categoria', 'Categoria', false)}${th('menorUnitarioMinor', 'Menor preço')}${th('media7DiasMinor', 'Média 7d')}${th('disc', 'vs média')}${th('delta', 'Δ scan')}${th('variacaoPercentual', 'Variação')}${th('anuncios', 'Anúncios')}${th('vendas7Dias', 'Vendas 7d')}${th('negociacoes', 'Negócios')}</tr></thead><tbody>
        ${shown.map((r) => `<tr class="click" data-item="${r.itemId}"><td><button class="star ${watch[r.itemId] ? 'on' : ''}" data-star="${r.itemId}" title="favoritar (entra no scan detalhado)">★</button></td>
          <td>${itemCell(r.nome, r.icone)}</td><td class="muted">${esc(r.categoria)}</td><td class="num">${z(r.menorUnitarioMinor)}</td><td class="num">${z(r.media7DiasMinor)}</td>
          <td class="num ${r.disc < -0.05 ? 'up' : r.disc > 0.05 ? 'down' : ''}">${pct(r.disc)}</td><td class="num ${r.delta < 0 ? 'up' : r.delta > 0 ? 'down' : ''}">${pct(r.delta)}</td>
          <td class="num">${r.variacaoPercentual == null ? '–' : (r.variacaoPercentual > 0 ? '+' : '') + r.variacaoPercentual + '%'}</td>
          <td class="num">${r.anuncios ?? '–'}</td><td class="num">${r.vendas7Dias ?? '–'}</td><td class="num">${r.negociacoes ?? '–'}</td></tr>`).join('') || '<tr><td colspan="11" class="empty">Nada aqui. Rode um sync ou mude os filtros.</td></tr>'}
      </tbody></table>
      <div class="pager"><button class="ghost" id="pp" ${m.page ? '' : 'disabled'}>‹</button> ${m.page + 1} / ${pages} <button class="ghost" id="pn" ${m.page < pages - 1 ? '' : 'disabled'}>›</button></div></div>`;
    const re = () => { m.page = 0; renderMarket(); };
    let t; $('#mq').oninput = (e) => { clearTimeout(t); t = setTimeout(() => { m.q = e.target.value; re(); $('#mq').focus(); $('#mq').setSelectionRange(m.q.length, m.q.length); }, 250); };
    $('#mcat').onchange = (e) => { m.cat = e.target.value; re(); };
    $('#moff').onchange = (e) => { m.offers = e.target.checked; re(); };
    $('#mfav').onchange = (e) => { m.fav = e.target.checked; re(); };
    $('#mdeal').onchange = (e) => { m.deals = e.target.checked; if (m.deals) { m.sort = 'disc'; m.asc = true; } re(); };
    v.querySelectorAll('[data-sort]').forEach((h) => (h.onclick = () => { if (m.sort === h.dataset.sort) m.asc = !m.asc; else { m.sort = h.dataset.sort; m.asc = h.dataset.sort === 'nome' || h.dataset.sort === 'categoria'; } renderMarket(); }));
    $('#pp').onclick = () => { m.page--; renderMarket(); };
    $('#pn').onclick = () => { m.page++; renderMarket(); };
  }

  async function toggleWatch(id) {
    const w = { ...(S.settings.watch || {}) };
    if (w[id]) delete w[id]; else w[id] = { at: Date.now() };
    const r = await api('/api/settings', { watch: w });
    S.settings = r.settings; S.plan = r.plan;
  }

  async function renderSetup() {
    const v = $('#view-setup');
    const s = S.settings;
    v.innerHTML = `
      <h2>Como sincronizar</h2>
      <div class="card">
        <ol>
          <li>Mostre a barra de favoritos (Ctrl+Shift+B) e <b>arraste este botão para ela</b>: &nbsp; <a class="bm" id="bm" href="#">RCI Sync</a>
            <div class="small muted">O botão só carrega o código atual do painel, então ele se atualiza sozinho. <b>Se você arrastou o botão antes de 27/11 às 17h, apague o antigo e arraste este de novo</b> (o antigo guardava uma cópia congelada do código).</div></li>
          <li>Abra o jogo, entre no personagem e abra o <b>Mercado Central</b> uma vez.</li>
          <li>Clique em <b>RCI Sync</b> na barra de favoritos. Este painel abre numa aba e recebe os dados. Na primeira vez, permita pop-ups para o site do jogo se o Chrome pedir.</li>
        </ol>
        <p class="muted small">O sync lê o mercado inteiro (${Math.ceil((S.scans.at(-1)?.total || 2000) / (s.perPage || 100))} páginas), seus anúncios, o histórico do Mercado e os detalhes de até ${s.deepLimit} itens (seus anúncios ativos primeiro, depois favoritos e itens que você vendeu). Leva cerca de 1 minuto. Ele usa a sessão que o jogo já tem aberta e não guarda seu login.</p>
        <details><summary class="muted small">Alternativa sem favorito: colar no Console (F12)</summary>
          <p class="small muted">Abra o Console na aba do jogo, cole o código e aperte Enter.</p>
          <button class="btn" id="copy-code">Copiar código</button> <span id="copied" class="muted small"></span></details>
      </div>

      <h2>Configurações</h2>
      <div class="card"><div class="form">
        <label>Intervalo entre chamadas (ms)</label><input type="number" min="150" step="50" id="s-delay" value="${s.delayMs}"><span class="muted small">Mais alto = mais gentil com o servidor.</span>
        <label>Itens por página no scan</label><input type="number" min="36" max="200" step="1" id="s-per" value="${s.perPage}"><span class="muted small">Se o servidor recusar, o sync volta para 36.</span>
        <label>Máx. itens no scan detalhado</label><input type="number" min="0" max="500" id="s-deep" value="${s.deepLimit}"><span class="muted small">Livro de ofertas + histórico de 30 dias por item.</span>
        <label>Detalhar itens que já vendi</label><input type="checkbox" id="s-sold" ${s.deepSold ? 'checked' : ''}><span></span>
        <label>Estudo de runas</label><input type="checkbox" id="s-runes" ${s.runeStudy ? 'checked' : ''}><span class="muted small">Lê todos os anúncios com runa de todos os equipamentos (≈3 min). Alimenta as abas Runas e Estratégia.</span>
        <label>Intervalo do estudo (horas)</label><input type="number" min="1" max="168" id="s-runeh" value="${s.runeStudyHours ?? 20}"><span class="muted small">Só roda se o último estudo tiver mais que isso. 1 por dia é o ideal para medir o que vendeu.</span>
        <label>Vigia de vendas (minutos)</label><input type="number" min="0" max="240" id="s-watch" value="${s.watchMin ?? 60}"><span class="muted small">Depois do sync, continua relendo o mercado a cada N minutos (60–120 é o bastante: o mercado anda devagar) e registra cada venda com preço e runas. Se um item vender 2× no mesmo intervalo, só a última venda tem as runas identificadas. 0 = desligada. Precisa da aba do jogo e desta aba abertas.</span>
        <label>Ler o Correio também</label><input type="checkbox" id="s-mail" ${s.scanMail ? 'checked' : ''}><span class="muted small">Opcional: o histórico do Mercado já traz as vendas. Precisa da janela do Correio aberta; o sync clica em cada mensagem.</span>
      </div><p><button class="btn primary" id="s-save">Salvar</button> <span id="s-ok" class="muted small"></span></p></div>

      <h2>Dados</h2>
      <div class="card"><p>Tudo fica em <code>market-tracker/data/</code> no seu PC. <a href="/api/export">Baixar backup (JSON)</a></p>
        ${S.syncs.length ? `<table><thead><tr><th>Sync</th><th class="num">Mercado</th><th class="num">Anúncios</th><th class="num">Eventos</th><th class="num">Detalhes</th><th class="num">Correio</th></tr></thead><tbody>
        ${S.syncs.slice().reverse().map((x) => `<tr><td>${dt(x.at)}</td><td class="num">${x.market ?? '–'}</td><td class="num">${x.listings ?? '–'}</td><td class="num">${x.events ?? '–'}</td><td class="num">${x.details ?? '–'}</td><td class="num">${x.mails ?? '–'}</td></tr>`).join('')}</tbody></table>` : '<div class="muted">Nenhum sync ainda.</div>'}</div>`;
    try { $('#bm').href = await (await fetch('/bookmarklet')).text(); } catch (e) {}
    $('#bm').onclick = (e) => { e.preventDefault(); alert('Arraste este botão para a barra de favoritos e use-o na aba do jogo.'); };
    $('#copy-code').onclick = async () => { const code = await (await fetch('/sync.js')).text(); await navigator.clipboard.writeText(code); $('#copied').textContent = 'copiado ✓'; };
    $('#s-save').onclick = async () => {
      const r = await api('/api/settings', { delayMs: +$('#s-delay').value, perPage: +$('#s-per').value, deepLimit: +$('#s-deep').value, deepSold: $('#s-sold').checked, scanMail: $('#s-mail').checked, runeStudy: $('#s-runes').checked, runeStudyHours: +$('#s-runeh').value || 20, watchMin: Math.max(0, +$('#s-watch').value || 0) });
      S.settings = r.settings; S.plan = r.plan; $('#s-ok').textContent = 'salvo ✓';
    };
  }

  /* ---------------- runes catalog ---------------- */
  let runesCache = null;
  const bar = (v, max) => (v > 0 ? `<div style="height:8px;border-radius:4px;background:var(--accent);width:${Math.max(2, Math.min(100, (v / max) * 100))}%"></div>` : '');
  async function renderRunes(force) {
    const v = $('#view-runes');
    if (!runesCache || force) { v.innerHTML = '<div class="empty">Carregando modelo…</div>'; runesCache = await api('/api/runes'); }
    const R = runesCache;
    const slots = Object.values(R.models).sort((a, b) => b.n - a.n);
    const st = R.studies.at(-1);
    if (!slots.length) { v.innerHTML = '<div class="card empty">Ainda não há dados de runas. O próximo sync faz o estudo (leva uns 3 minutos a mais).</div>'; return; }
    if (!ui.slot || !R.models[ui.slot]) ui.slot = slots[0].slot;
    const rep = await api('/api/slot?name=' + encodeURIComponent(ui.slot));
    const m = R.models[ui.slot];
    const maxP = Math.max(...m.stats.map((s) => s.premP90), 0.01);
    const tapeN = (S.tape || []).length, tapeM = (S.tape || []).filter((t) => t.matched).length;
    const items = rep.items;
    const sold7 = items.reduce((t, i) => t + i.vendas7d, 0), listed = items.reduce((t, i) => t + i.anuncios, 0);
    const offer = (o) => (o ? `<b>${zs(o.unit)}</b> <span class="muted small">${esc(o.nome || '')}</span>` : '–');
    v.innerHTML = `
      <h2>Slots de equipamento</h2>
      <p class="muted small">Cada slot é um mercado: um comprador que quer, por exemplo, Conjuração variável num acessório compara anéis, luvas e brincos ao mesmo tempo. Aqui: os itens que disputam o slot, quanto deles realmente vende, e quanto custa cada runa agora.
        ${st ? `Estudo: ${dt(st.at)}, ${st.listings.toLocaleString('pt-BR')} anúncios.` : ''} Vendas detectadas pela vigia: ${tapeN} (${tapeM} com runas identificadas).</p>
      <div class="toolbar">${slots.map((s) => `<button class="ghost ${s.slot === ui.slot ? 'btn primary' : ''}" data-slot="${esc(s.slot)}" ${s.n < 300 ? 'title="poucos anúncios: estimativas fracas"' : ''}>${esc(s.slot)} <span class="muted small">${s.n}${s.n < 300 ? ' ⚠' : ''}</span></button>`).join('')}</div>
      <div class="tiles">
        <div class="tile"><div class="k">Itens no slot</div><div class="v">${items.length}</div><div class="s">${items.filter((i) => i.vendas7d > 0).length} venderam na semana</div></div>
        <div class="tile"><div class="k">Vendas 7d / anúncios</div><div class="v">${sold7} / ${listed}</div><div class="s">giro ${pct(sold7 / Math.max(1, sold7 + listed), false)} · estoque p/ ${sold7 ? (listed / (sold7 / 7)).toFixed(1) : '∞'} dias</div></div>
        <div class="tile"><div class="k">Refino</div><div class="v">${pct(m.refPct)}</div><div class="s">por nível</div></div>
        <div class="tile"><div class="k">Carta</div><div class="v">${pct(m.cardPct)}</div></div>
        <div class="tile"><div class="k">Modelo de runas</div><div class="v">${m.r2 != null ? Math.round(m.r2 * 100) + '%' : '–'}</div><div class="s">explicado · erro típico ×${Math.exp(m.sd).toFixed(1)}${m.n < 300 ? ' · <span class="chip warn">dados fracos</span>' : ''}</div></div>
      </div>

      <h3>Ranking de runas neste slot</h3>
      <div class="card" style="overflow:auto"><table><thead><tr><th>#</th><th>Runa</th>
        <th class="num" title="anúncios no estudo com esta runa">À venda</th>
        <th class="num" title="anúncios em que esta é a ÚNICA runa: o preço mais limpo do status">Só ela</th><th class="num" title="preço mediano quando é a única runa, em múltiplos do item sem runa">Preço só com ela</th>
        <th class="num" title="prêmio do modelo no valor típico">Prêmio típico</th><th class="num">Valor alto (90%)</th><th class="num">Prêmio alto</th>
        <th class="num" title="parte do estoque com esta runa parada há mais de 3 dias: alto = pouca procura">Parado 3d+</th>
        <th class="num" title="vendas reais com esta runa: vigia + anúncios que sumiram entre estudos + as suas">Vendas reais</th><th class="num" title="vendas ÷ (vendas + anúncios)">Giro</th>
        <th class="num">Mais barato agora (típico+)</th></tr></thead><tbody>
        ${rep.stats.map((s, i) => `<tr><td class="muted">${i + 1}</td><td><b>${esc(s.stat)}</b></td><td class="num">${s.offers}</td>
          <td class="num">${s.singleN || '–'}</td><td class="num">${s.singleMedRel ? '×' + s.singleMedRel.toFixed(1) : '–'}</td>
          <td class="num">${pct(s.premMed)} <span class="muted small">(${+s.medVal.toFixed(1)})</span></td><td class="num">${+s.p90Val.toFixed(1)}</td><td class="num"><b>${pct(s.premP90)}</b></td>
          <td class="num ${s.staleShare > 0.6 ? 'down' : s.staleShare < 0.3 ? 'up' : ''}">${s.staleShare == null ? '–' : pct(s.staleShare, false)}</td>
          <td class="num">${s.soldN || '–'}</td><td class="num">${s.soldN >= 3 ? pct(s.sellThrough, false) : '–'}</td>
          <td class="num">${offer(s.cheapTypical)}</td></tr>`).join('')}
      </tbody></table>
      <p class="muted small">Ordenado por <b>valor × procura</b>: prêmio típico da runa × (giro real quando há 5+ vendas conhecidas; senão, a parte do estoque que <i>não</i> está parada há 3+ dias). "Só ela" mostra o preço quando é a única runa da peça (a maioria dos compradores procura um status só). Prêmio = quanto a runa soma ao mesmo item sem ela; cresce com log(1 + valor). Vendas reais conhecidas neste slot: ${rep.salesKnown} (crescem a cada ciclo da vigia e a cada estudo diário).</p></div>

      <h3>Mais runas valem mais?</h3>
      <div class="card" style="overflow:auto"><table><thead><tr><th>Runas na peça</th><th class="num">À venda</th><th class="num" title="preço mediano em múltiplos do item sem runa">Preço pedido (×base)</th><th class="num">Parado 3d+</th><th class="num">Vendas reais</th><th class="num">Preço vendido (×base)</th><th class="num">Giro</th></tr></thead><tbody>
        ${(rep.runeCount || []).map((g) => `<tr><td>${g.n === 0 ? 'sem runa' : g.n >= 4 ? '4 ou mais' : g.n}</td><td class="num">${g.asks}</td><td class="num">${g.medRel ? '×' + g.medRel.toFixed(1) : '–'}</td><td class="num">${g.staleShare == null ? '–' : pct(g.staleShare, false)}</td><td class="num">${g.sold || '–'}</td><td class="num">${g.soldMedRel ? '×' + g.soldMedRel.toFixed(1) : '–'}</td><td class="num">${g.sold >= 3 ? pct(g.sellThrough, false) : '–'}</td></tr>`).join('')}
      </tbody></table></div>

      <h3>Itens que disputam o slot</h3>
      <div class="card" style="overflow:auto"><table><thead><tr><th>Item</th><th class="num" title="valor estimado do item sem runas, pelo modelo">Base</th><th class="num">Menor pedido</th><th class="num" title="média das vendas reais nos últimos 7 dias">Média vendida 7d</th><th class="num">Última venda</th>
        <th class="num">Vendas 7d</th><th class="num">Anúncios</th><th class="num" title="vendas / (vendas + anúncios): quanto do que aparece realmente sai">Giro</th><th class="num" title="anúncios ÷ vendas por dia">Estoque p/</th><th class="num">Detectadas</th></tr></thead><tbody>
        ${items.map((i) => `<tr class="click" data-item="${i.itemId}"><td>${itemCell(i.nome, i.icone)}</td><td class="num">${zs(i.base)}</td><td class="num">${zs(i.min)}</td><td class="num">${zs(i.avg7)}</td>
          <td class="num">${i.last ? zs(i.last.unitarioMinor) + ` <span class="muted small">${ago(i.last.em)}</span>` : '–'}</td><td class="num">${i.vendas7d}</td><td class="num">${i.anuncios}</td>
          <td class="num ${i.sellThrough < 0.15 ? 'down' : i.sellThrough > 0.5 ? 'up' : ''}">${pct(i.sellThrough, false)}</td><td class="num">${i.daysOfStock == null ? (i.anuncios ? '∞' : '–') : i.daysOfStock.toFixed(1) + ' d'}</td><td class="num">${i.detected || '–'}</td></tr>`).join('')}
      </tbody></table></div>

      <h3>Vendas detectadas neste slot</h3>
      <div class="card" style="overflow:auto">${rep.sales.length ? `<table><thead><tr><th>Quando</th><th>Item</th><th class="num">Preço</th><th class="num">Ficou à venda</th><th></th></tr></thead><tbody>
        ${rep.sales.map((t) => `<tr class="click" data-item="${t.itemId}"><td>${dt(t.at)}</td><td>${itemCell(t.nome, byId.get(t.itemId)?.icone, t.matched ? { refino: t.refino, opcoes: t.opcoes, cartas: t.cartas } : null)}</td><td class="num">${z(t.unit)}</td>
          <td class="num">${t.listedAt ? dur(t.at - t.listedAt) : '–'}</td><td class="small muted">${t.matched ? 'runas identificadas' : t.vanished ? `${t.vanished} anúncio(s) sumiram, nenhum no preço` : 'sem detalhe'}</td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">Nada ainda. Ligue a vigia (Sync &amp; config) e deixe o jogo aberto: cada venda aparece aqui com preço e runas.</div>'}</div>`;
    v.querySelectorAll('[data-slot]').forEach((b) => (b.onclick = () => { ui.slot = b.dataset.slot; renderRunes(); }));
  }

  /* ---------------- strategy: sell simulator + resale opportunities ---------------- */
  ui.sim = { id: null, H: null, k: null, hold: null, custom: null };
  const parseRunes = (txt) => String(txt || '').split(/[,;\n]/).map((s) => s.trim()).filter(Boolean).map((t) => ({ texto: t }));
  async function renderStrategy() {
    const v = $('#view-strategy');
    const active = S.listings.filter((l) => l.status === 'ATIVA');
    const sm = ui.sim;
    if (sm.H == null) sm.H = patience();
    if (sm.k == null) sm.k = +(S.sim?.k || 2.5).toFixed(1);
    if (sm.hold == null) sm.hold = holdPref();
    if (!sm.id && !sm.custom && active[0]) sm.id = active[0].id;
    const gearNames = [...byId.values()].filter((r) => ['armas', 'armaduras', 'acessorios'].includes(r.categoria)).map((r) => r.nome).sort();
    v.innerHTML = `
      <h2>Simulador de venda</h2>
      <div class="card">
        <div class="toolbar">
          <select id="sim-pick"><option value="">— item personalizado —</option>${active.map((l) => `<option value="${esc(l.id)}" ${l.id === sm.id ? 'selected' : ''}>${esc(l.nome)}${l.refino ? ' +' + l.refino : ''} · ${esc(optText(l.opcoes) || 'sem runas')} · ${z(l.precoMinor / (l.quantidade || 1))}</option>`).join('')}</select>
          <span id="sim-custom" ${sm.id ? 'hidden' : ''}>
            <input id="sim-item" list="gear-names" placeholder="Item (ex: Manteau)" value="${esc(sm.custom?.nome || '')}" style="width:190px">
            <input id="sim-runes" placeholder="Runas (ex: ATQ +6, Crítico +2)" value="${esc(sm.custom?.runes || '')}" style="width:230px">
            <input id="sim-ref" type="number" min="0" max="10" value="${sm.custom?.refino || 0}" style="width:60px" title="refino">
            <button class="btn" id="sim-go">Calcular</button></span>
          <datalist id="gear-names">${gearNames.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
        </div>
        <div class="toolbar">
          <label class="small muted">Paciência <input type="range" id="sim-H" min="1" max="60" value="${sm.H}"> <b id="sim-Hv">${sm.H} dias</b></label>
          <label class="small muted" title="quanto a chance de venda cai quando o preço sobe. 2 = preço 2× maior vende ~4× mais devagar">Sensibilidade a preço k <input type="range" id="sim-k" min="0.5" max="6" step="0.1" value="${sm.k}"> <b id="sim-kv">${sm.k}</b></label>
          <label class="small muted" title="se não vender no prazo, quanto vale continuar com o item (relistar depois, usar). Também vale para as sugestões em Meus anúncios">Ficar com o item vale <input type="range" id="sim-hold" min="0" max="1" step="0.05" value="${sm.hold}"> <b id="sim-holdv">${Math.round(sm.hold * 100)}%</b> do justo</label>
          <span class="muted small">${S.sim?.assumed ? 'k ainda é uma hipótese: calibra sozinho depois de alguns estudos diários.' : `k calibrado: ${(S.sim?.k || 0).toFixed(2)} (${S.sim?.n} anúncios)`}</span>
        </div>
        <div id="sim-out"></div>
      </div>
      <h2>Oportunidades de revenda</h2>
      <p class="muted small">Anúncios com runas pedindo bem menos que o valor justo, só de itens que vendem (≥2 vendas/semana). O valor justo já é limitado pelas vendas reais do item e pelos substitutos do slot. Ordenado por lucro × giro. Lucro = 95% do valor justo − preço pedido. O modelo erra (erro típico mostrado na aba Runas): confira o item no jogo antes de comprar.</p>
      <div class="card" id="opps" style="overflow:auto"><div class="empty">Carregando…</div></div>
      <h2>Onde focar</h2>
      <div class="card" id="focus"><div class="empty">Carregando…</div></div>`;
    const go = () => runSim().catch((e) => ($('#sim-out').innerHTML = `<div class="empty">${esc(e.message)}</div>`));
    $('#sim-pick').onchange = (e) => { sm.id = e.target.value || null; $('#sim-custom').hidden = !!sm.id; if (sm.id) go(); };
    $('#sim-go').onclick = () => { sm.custom = { nome: $('#sim-item').value, runes: $('#sim-runes').value, refino: +$('#sim-ref').value || 0 }; sm.id = null; go(); };
    $('#sim-H').oninput = (e) => { sm.H = +e.target.value; $('#sim-Hv').textContent = sm.H + ' dias'; go(); };
    $('#sim-k').oninput = (e) => { sm.k = +e.target.value; $('#sim-kv').textContent = sm.k; go(); };
    $('#sim-hold').oninput = (e) => { sm.hold = +e.target.value; localStorage.rciHold = sm.hold; $('#sim-holdv').textContent = Math.round(sm.hold * 100) + '%'; renderMine(); go(); };
    go();
    renderOpps();
    renderFocus();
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
      <h3>${esc(title)}</h3>
      <div class="tiles">
        <div class="tile"><div class="k">Valor justo (modelo)</div><div class="v">${z(inp.F)}</div><div class="s">${fairInfo ? `base do item ${zs(fairInfo.base)} · confiança ${fairInfo.confidence}${fairInfo.capped ? ' · limitado ao anúncio do 90º percentil' : ''}` : 'média 7d do item'}</div></div>
        <div class="tile"><div class="k">Velocidade do item</div><div class="v">${(inp.h0 * 100).toFixed(1)}%</div><div class="s">chance/dia de vender um anúncio no valor justo</div></div>
        <div class="tile"><div class="k">Similar mais barato</div><div class="v">${z(inp.S)}</div><div class="s">${comps.length} similares (igual ou melhor)</div></div>
        <div class="tile"><div class="k">Sugerido (${Math.round(targetP() * 100)}% em ${inp.H}d)</div><div class="v">${z(best.p)}</div><div class="s">${pct(bestE.P, false)} de chance · ~${dur(bestE.days * DAY)}${c.target.floored ? ' · no piso de 60%' : ''}</div></div>
        <div class="tile"><div class="k">Máximo valor esperado</div><div class="v">${z(evBest.p)}</div><div class="s">${pct(evBest.P, false)} de chance · aposta em esperar</div></div>
        ${cur ? `<div class="tile"><div class="k">Seu preço</div><div class="v">${z(mine)}</div><div class="s">${pct(cur.P, false)} em ${inp.H}d · ~${dur(cur.days * DAY)}</div></div>` : ''}
      </div>
      ${fairInfo?.bySales ? `<p class="small"><span class="chip warn">limitado por vendas reais</span> o modelo dava ${z(fairInfo.modelValue)}, mas as vendas do item (média 7d / última) ficam em ${z(fairInfo.bySales)}; o valor justo foi limitado a 3× isso.</p>` : ''}
      ${fairInfo?.bySubstitute ? `<p class="small"><span class="chip warn">limitado por substituto</span> ${esc(fairInfo.bySubstitute.nome)} com runas iguais ou melhores está a ${z(fairInfo.bySubstitute.unit)} (≈ ${z(fairInfo.bySubstitute.adj)} ajustado pela base).</p>` : ''}
      ${(sm.subs || []).length ? `<details ${fairInfo?.bySubstitute ? 'open' : ''}><summary class="small">Alternativas no mesmo slot que um comprador poderia levar (${sm.subs.length})</summary><table><thead><tr><th>Item</th><th class="num">Pede</th><th class="num">Base vs a sua</th><th class="num">Equivale a</th></tr></thead><tbody>
        ${sm.subs.map((x) => `<tr><td>${itemCell(x.nome || '#' + x.itemId, x.icone, { refino: x.refino, opcoes: x.opcoes })}</td><td class="num">${z(x.unit)}</td><td class="num">${x.sameItem ? 'mesmo item' : pct(1 / x.ratio - 1)}</td><td class="num">${z(x.adj)}${x.outlier ? ' <span class="chip" title="pedido abaixo de 25% das vendas reais do próprio item: provavelmente encalhado, não define preço">ignorado</span>' : ''}</td></tr>`).join('')}</tbody></table></details>` : ''}
      ${parts.length ? `<p class="small">Valor justo (modelo) = base ${zs(fairInfo.base)} ${parts.map((p) => `× (1 ${p.pct >= 0 ? '+' : '−'} ${Math.abs(Math.round(p.pct * 100))}% <span class="muted">${esc(p.stat)} ${+(+p.value).toFixed(1)}</span>)`).join(' ')}</p>` : ''}
      <div class="grid2">
        <div><h3>Valor esperado em ${inp.H} dias, por preço</h3><div id="ch-ev"></div></div>
        <div><h3>Chance de vender em ${inp.H} dias, por preço</h3><div id="ch-p"></div></div>
      </div>
      <table style="margin-top:10px"><thead><tr><th class="num">Preço</th><th class="num">vs justo</th><th class="num">Chance em ${inp.H}d</th><th class="num">Tempo esperado</th><th class="num">Líquido se vender × chance</th><th class="num">Valor esperado</th><th></th></tr></thead><tbody>
        ${ladder.map((p) => { const e = evalAt(inp, p); return `<tr><td class="num">${z(p)}</td><td class="num">${pct(p / inp.F - 1)}</td><td class="num">${pct(e.P, false)}</td><td class="num">${dur(e.days * DAY)}</td><td class="num">${z(e.sold)}</td><td class="num">${z(e.ev)}</td><td class="small muted">${Math.abs(p - best.p) < 1 ? 'sugerido' : mine && Math.abs(p - mine) < 1 ? 'seu preço' : inp.S && Math.abs(p - (inp.S - 1)) < 1 ? '1 abaixo do similar' : ''}</td></tr>`; }).join('')}
      </tbody></table>
      <p class="muted small">Modelo: chance diária = velocidade do item × (preço / justo)<sup>−k</sup>, cortada para 30% acima do similar mais barato (os compradores levam o mais barato primeiro). Valor esperado = 95% do preço × chance de vender em ${inp.H} dias + (1 − chance) × ${Math.round(inp.hold * 100)}% do valor justo (você continua com o item). Mais paciência ou mais valor em ficar com o item → preço sugerido maior.</p>`;
    const marks = [{ t: best.p, label: 'sugerido' }, { t: evBest.p, label: 'máx. valor', color: 'var(--accent)', dash: true, row: 3 }, ...(mine ? [{ t: mine, label: 'seu', color: 'var(--ink2)', dash: true, row: 1 }] : []), ...(inp.S ? [{ t: inp.S, label: 'similar', color: 'var(--bad)', dash: true, row: 2 }] : [])];
    Charts.line($('#ch-ev'), c.pts.map((p) => ({ t: p.p, v: p.ev, tip: `<b>${z(p.p)}</b><br>valor esperado ${z(p.ev)}<br><span class="muted">${pct(p.P, false)} em ${inp.H}d</span>` })), { numericX: true, logX: true, marks, height: 220 });
    Charts.line($('#ch-p'), c.pts.map((p) => ({ t: p.p, v: p.P, tip: `<b>${z(p.p)}</b><br>${pct(p.P, false)} de chance em ${inp.H}d<br><span class="muted">~${dur(p.days * DAY)}</span>` })), { numericX: true, logX: true, marks, height: 220, yMax: 1, yFmt: (v) => Math.round(v * 100) + '%' });
  }

  async function renderOpps() {
    const el = $('#opps');
    const ops = await api('/api/opportunities');
    if (!ops.length) { el.innerHTML = '<div class="empty">Nada ainda. Precisa de um estudo de runas completo (vem no próximo sync).</div>'; return; }
    el.innerHTML = `<table><thead><tr><th>Item</th><th class="num">Pede</th><th class="num">Valor justo</th><th class="num">Lucro após taxa</th><th class="num">Retorno</th><th>Confiança</th><th class="num" title="vendas / (vendas + anúncios) do item">Giro</th><th class="num">Vendas 7d</th><th class="num">Revenda esperada</th></tr></thead><tbody>
      ${ops.slice(0, 80).map((o) => `<tr class="click" data-item="${o.itemId}"><td>${itemCell(o.nome || '#' + o.itemId, o.icone, o)}</td><td class="num">${z(o.unit)}</td><td class="num">${z(o.fair)}</td><td class="num up">${z(o.profit)}</td><td class="num">${pct(o.roi)}</td><td class="small">${o.confidence}${o.bySales ? ' <span class="chip warn" title="limitado pelas vendas reais">vendas</span>' : ''}${o.bySubstitute ? ` <span class="chip warn" title="limitado por ${esc(o.bySubstitute.nome)}">substituto</span>` : ''}</td><td class="num">${pct(o.sellThrough, false)}</td><td class="num">${o.vendas7d ?? '–'}</td><td class="num">${o.h0 ? '~' + dur(DAY / o.h0) : '–'}</td></tr>`).join('')}
    </tbody></table>`;
  }

  async function renderFocus() {
    const el = $('#focus');
    if (!runesCache) runesCache = await api('/api/runes');
    const slots = Object.values(runesCache.models).sort((a, b) => b.n - a.n);
    if (!slots.length) { el.innerHTML = '<div class="empty">Sem modelo ainda.</div>'; return; }
    el.innerHTML = `<p class="small muted">Runas que mais valorizam cada slot (prêmio no valor alto). Ao decidir o que guardar, vender ou procurar, priorize estas.</p><table><thead><tr><th>Slot</th><th>1ª</th><th>2ª</th><th>3ª</th><th class="num">Refino/nível</th></tr></thead><tbody>
      ${slots.map((s) => { const top = s.stats.filter((x) => x.n >= 8 && x.premP90 > 0).slice(0, 3); return `<tr><td>${esc(s.slot)}</td>${[0, 1, 2].map((i) => `<td>${top[i] ? `${esc(top[i].stat)} <span class="muted small">${pct(top[i].premP90)}</span>` : '–'}</td>`).join('')}<td class="num">${pct(s.refPct)}</td></tr>`; }).join('')}
    </tbody></table>`;
  }

  /* ---------------- AI strategy brief ----------------
     The dashboard condenses what it knows into a JSON digest; the local server feeds it to the Claude Code CLI. */
  const r0 = (v) => (v == null || !isFinite(v) ? null : Math.round(v));
  const runesTxt = (o) => (o || []).map((x) => x.texto).join(', ');
  async function buildDigest() {
    if (!runesCache) runesCache = await api('/api/runes');
    const opps = await api('/api/opportunities');
    const now = Date.now();
    const sales = salesRows();
    const active = S.listings.filter((l) => l.status === 'ATIVA').map(analyzeListing);
    const sum = (arr, f) => arr.reduce((t, x) => t + (f(x) || 0), 0);
    const in7 = sales.filter((x) => now - x.at < 7 * DAY), in30 = sales.filter((x) => now - x.at < 30 * DAY);
    const slots = Object.values(runesCache.models).sort((a, b) => b.n - a.n);
    // per-slot market numbers from the latest list
    const slotMarket = {};
    for (const it of S.items) {
      if (it.moeda !== 'ZENY' || !['armas', 'armaduras', 'acessorios'].includes(it.categoria)) continue;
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

  // Minimal Markdown -> HTML (headings, bold/italic, code, lists, tables, paragraphs). Input is escaped first.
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
        html += '<table><thead><tr>' + cells(ln).map((c) => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>';
        i += 2;
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { html += '<tr>' + cells(lines[i]).map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>'; i++; }
        html += '</tbody></table>'; i--; continue;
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

  ui.brief = { id: null, text: null, busy: false, error: null };
  async function renderBrief() {
    const v = $('#view-brief');
    const b = ui.brief;
    const list = await api('/api/briefs').catch(() => []);
    if (!b.text && list[0] && !b.busy) { const r = await api('/api/brief/' + list[0].id).catch(() => null); if (r) { b.id = r.id; b.text = r.text; } }
    v.innerHTML = `
      <h2>Análise de estratégia (IA)</h2>
      <p class="muted small">O painel resume seus anúncios, preços sugeridos, slots, vendas detectadas e oportunidades, e pede ao Claude (pelo Claude Code instalado neste PC, sem chave de API) um plano de ação. O Claude só recebe esse resumo e não tem ferramentas: não mexe em nada. Leva 1 a 3 minutos.</p>
      <div class="card">
        <div class="toolbar">
          <input id="br-focus" class="grow" placeholder="Pergunta opcional (ex: vale a pena farmar runas de Conjuração para acessórios?)" value="${esc(b.focus || '')}">
          <select id="br-lang"><option value="pt" ${b.lang !== 'en' ? 'selected' : ''}>Português</option><option value="en" ${b.lang === 'en' ? 'selected' : ''}>English</option></select>
          <button class="btn primary" id="br-go" ${b.busy ? 'disabled' : ''}>${b.busy ? 'Gerando…' : 'Gerar análise'}</button>
          <button class="ghost" id="br-data" title="ver exatamente o que é enviado">ver dados</button>
        </div>
        ${b.error ? `<div class="card" style="border-color:#e5604f88"><b>Não deu certo.</b> ${b.auth ? 'O Claude Code deste PC não está logado (a sessão expirou). Abra um terminal, rode <code>claude</code>, digite <code>/login</code> e entre na sua conta; depois clique em Gerar de novo.' : ''}<pre class="small" style="white-space:pre-wrap;color:var(--ink2)">${esc(b.error)}</pre></div>` : ''}
        <pre id="br-digest" class="small code" hidden style="max-height:300px"></pre>
      </div>
      <div class="grid2" style="grid-template-columns: 1fr 260px">
        <div class="card brief">${b.busy ? '<div class="empty">O Claude está analisando seus dados…</div>' : b.text ? md(b.text) : '<div class="empty">Nenhuma análise ainda. Clique em Gerar análise.</div>'}</div>
        <div class="card"><h3 style="margin-top:0">Análises anteriores</h3>${list.length ? list.map((x) => `<div><a href="#" data-brief="${esc(x.id)}">${dt(x.at)}</a>${x.focus ? ` <span class="muted small">· ${esc(x.focus.slice(0, 40))}</span>` : ''}</div>`).join('') : '<div class="muted small">–</div>'}</div>
      </div>`;
    $('#br-go').onclick = async () => {
      b.focus = $('#br-focus').value.trim(); b.lang = $('#br-lang').value; b.busy = true; b.error = null; b.auth = false;
      renderBrief();
      try {
        const digest = await buildDigest();
        const r = await api('/api/brief', { digest, focus: b.focus, lang: b.lang });
        if (r.ok) { b.id = r.id; b.text = r.text; } else { b.error = r.error; b.auth = !!r.auth; }
      } catch (e) { b.error = e.message; }
      b.busy = false;
      renderBrief();
    };
    $('#br-data').onclick = async () => { const el = $('#br-digest'); if (el.hidden) { el.textContent = JSON.stringify(await buildDigest(), null, 1); } el.hidden = !el.hidden; };
    v.querySelectorAll('[data-brief]').forEach((a) => (a.onclick = async (e) => { e.preventDefault(); const r = await api('/api/brief/' + a.dataset.brief); b.id = r.id; b.text = r.text; b.error = null; renderBrief(); }));
  }

  /* ---------------- repricing queue ----------------
     Each row = one of my listings to reprice (cancel + collect from mail + list again) or pull (cancel only).
     Commands go to the game tab (the window that opened this dashboard through the RCI Sync bookmark);
     nothing runs unless the player clicks Executar on that row. "Simular" only reads and shows the requests. */
  const gameLink = () => !!(window.opener && !window.opener.closed && sessionStorage.rciNonce);
  const pendingCmds = new Map();
  addEventListener('message', (e) => {
    if (e.origin !== GAME_ORIGIN || !e.data || e.data.rci !== 'data' || e.data.kind !== 'cmd-result') return;
    const p = e.data.payload || {}, res = pendingCmds.get(p.id);
    if (res) { pendingCmds.delete(p.id); res(p); }
  });
  function sendCmd(cmd, args) {
    return new Promise((resolve) => {
      if (!gameLink()) return resolve({ ok: false, error: 'Sem ligação com a aba do jogo: abra este painel pelo botão RCI Sync na aba do jogo.' });
      const id = Math.random().toString(36).slice(2);
      pendingCmds.set(id, resolve);
      window.opener.postMessage({ rci: 'cmd', nonce: sessionStorage.rciNonce, id, cmd, args }, GAME_ORIGIN);
      setTimeout(() => { if (pendingCmds.has(id)) { pendingCmds.delete(id); resolve({ ok: false, error: 'O jogo não respondeu em 3 min (a aba do jogo foi recarregada? rode o RCI Sync de novo).' }); } }, 180000);
    });
  }
  async function saveQueue(op, item) {
    const r = await fetch('/api/queue', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ op, item }) }).then((x) => x.json());
    if (r.ok === false) { await load(); throw new Error(r.error || 'fila desatualizada'); }
    S.queue = r.queue;
  }
  /* Ask the game tab for my current listings + history and store them, so the page never works on stale listings. */
  async function refreshMine() {
    const r = await sendCmd('mine', {});
    if (r.ok && r.mine) { await api('/api/ingest', { kind: 'mine', ...r.mine }); await load(); return true; }
    return false;
  }
  async function addToQueue(listingId, toPrice, action = 'reprice') {
    const L = S.listings.find((l) => l.id === listingId);
    if (!L) return;
    await saveQueue('add', { id: L.id, nome: L.nome, itemId: L.itemId, refino: L.refino || 0, opcoes: L.opcoes || [], cartas: L.cartas || [], quantidade: L.quantidade || 1, icone: L.icone,
      fromPrice: L.precoMinor / (L.quantidade || 1), toPrice: Math.round(toPrice), action, status: 'planejado', log: [] });
    renderMine();
  }
  const stepText = (s) => `${s.step}: ${s.ok ? 'feito' : s.skipped ? s.skipped : s.would ? 'enviaria ' + (typeof s.would === 'string' ? s.would : `${s.would.method} ${s.would.path} ${JSON.stringify(s.would.body)}`) : s.note || (s.collected ? 'coletado' : s.found === false ? 'não encontrado' : '')}`;
  /* After a successful cancel, the market's view of the inventory can lag the game by minutes (the server sees the item
     only after the game saves the character). Instead of failing, retry just the listing step every 90 s for 15 min. */
  const waiting = new Map();
  /* Nudge listings (1 cheap item listed only to make the market re-read the inventory) are cancelled after the
     game's 1-hour lock and collected back from the mail: a "limpeza" row in the queue does it automatically. */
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
      if (pendingCmds.size) { scheduleCleanup({ ...cur, unlockAt: Date.now() - 30000 }); return; }   // busy: try again in a moment
      const r = await sendCmd('pull', { listingId: q.id, nome: q.nome, itemId: q.itemId, collect: true });
      const tries = (cur.tries || 0) + 1;
      const done = r.ok || r.sold;
      try { await saveQueue('update', { id: q.id, tries, status: r.sold ? 'vendido' : done ? 'limpo' : tries >= 6 ? 'erro' : 'limpeza agendada', unlockAt: done ? cur.unlockAt : Date.now() + 240000 - 60000,
        note: done ? 'cancelado e coletado' : r.error, log: [...(cur.log || []), { at: Date.now(), ok: !!r.ok, lines: (r.steps || []).map(stepText), error: r.error || null }].slice(-6) }); } catch (e) {}
      if (!done && tries < 6) scheduleCleanup({ ...cur, unlockAt: Date.now() + 240000 - 60000 });
      await refreshMine(); renderMine();
    }, wait));
  }
  function scheduleListRetry(q, attempt = 1) {
    clearTimeout(waiting.get(q.id));
    if (attempt > 10) { saveQueue('update', { id: q.id, status: 'erro', note: 'O item não apareceu no inventário do mercado em 15 min. Confira na Mochila e use "anunciar do inventário".' }).then(renderMine).catch(() => {}); return; }
    waiting.set(q.id, setTimeout(async () => {
      const cur = (S.queue || []).find((x) => x.id === q.id);
      if (!cur || cur.status !== 'aguardando item') return;
      const r = await sendCmd('list', { listingId: q.id, nome: q.nome, itemId: q.itemId, refino: q.refino, opcoes: q.opcoes, cartas: q.cartas, precoMinor: q.toPrice, allowNudge: !cur.nudged });
      if (r.nudge) { await trackNudge(r.nudge); try { await saveQueue('update', { id: q.id, nudged: true }); } catch (e) {} }
      if (r.ok) {
        const log = [...(cur.log || []), { at: Date.now(), ok: true, lines: (r.steps || []).map(stepText), error: null }].slice(-6);
        try { await saveQueue('update', { id: q.id, status: 'relistado', log, note: '' }); } catch (e) {}
        await refreshMine(); renderMine();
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
    try { await saveQueue('update', { id: q.id, status: dryRun ? q.status : 'executando' }); } catch (e) { alert(e.message); renderMine(); return; }
    renderMine();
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
    if (!dryRun && !opts.noRefresh) await refreshMine();   // pick up the new listing / cancellation right away
    renderMine();
  }
  function queueCard() {
    const Q = S.queue || [];
    if (!Q.length) return '';
    const link = gameLink();
    return `<div class="card" style="border-color:#8a6d28">
      <div class="toolbar"><h3 style="margin:0">Fila de reprecificação (${Q.length})</h3><span class="grow"></span>
        ${link ? '<button class="ghost small" id="q-refresh" title="lê seus anúncios agora pela aba do jogo">atualizar meus anúncios</button> <span class="chip good">ligado à aba do jogo</span>' : '<span class="chip warn" title="Os comandos são executados pela aba do jogo. Abra este painel clicando no RCI Sync dentro do jogo.">sem ligação com o jogo</span>'}</div>
      <p class="muted small">Cada linha só roda quando você clica em Executar (e confirma). Reprecificar = cancelar o anúncio, coletar o item do Correio e anunciar de novo. Anúncios ficam travados 1h depois de criados (regra do jogo). "Simular" só lê e mostra o que seria enviado.</p>
      <table><thead><tr><th>Item</th><th class="num">Atual</th><th>Ação</th><th class="num">Novo preço un.</th><th>Situação</th><th></th></tr></thead><tbody>
      ${Q.map((q) => { const last = (q.log || []).at(-1); return `<tr>
        <td>${itemCell(q.nome, q.icone, q)}</td><td class="num">${z(q.fromPrice)}</td>
        <td>${q.action === 'cleanup' ? '<span class="small muted" title="anúncio de 1 item barato só para forçar o mercado a reler o inventário">limpeza (atualização do inventário)</span>' : `<select data-qaction="${esc(q.id)}">`}<option value="reprice" ${q.action !== 'pull' ? 'selected' : ''}>reprecificar</option><option value="pull" ${q.action === 'pull' ? 'selected' : ''}>retirar</option>${q.action === 'cleanup' ? '' : `<option value="list" ${q.action === 'list' ? 'selected' : ''}>anunciar do inventário</option></select>`}</td>
        <td class="num">${q.action === 'pull' || q.action === 'cleanup' ? '–' : `<input type="number" min="1" step="1" value="${q.toPrice}" data-qprice="${esc(q.id)}" style="width:110px;text-align:right">`}</td>
        <td><span class="chip ${q.status === 'erro' ? 'bad' : /relistado|retirado|vendido|anunciado|limpo/.test(q.status) ? 'good' : /aguardando item|limpeza agendada/.test(q.status) ? 'warn' : ''}">${esc(q.status)}</span>${q.note && (q.status === 'aguardando item' || q.status === 'limpeza agendada') ? `<div class="small muted">${esc(q.note)}</div>` : ''}
          ${last ? `<div class="small muted" style="max-width:420px;white-space:normal">${last.dryRun ? 'simulação: ' : ''}${esc(last.error || '')}${last.lines.map((l) => '<br>· ' + esc(l)).join('')}</div>` : ''}</td>
        <td style="white-space:nowrap">${q.action === 'cleanup' ? '' : `<button class="ghost small" data-qsim="${esc(q.id)}" ${link ? '' : 'disabled'}>simular</button>`}
          ${q.action === 'cleanup' ? '' : `<button class="btn primary small" data-qrun="${esc(q.id)}" ${link && !pendingCmds.size ? '' : 'disabled'}>${q.status === 'erro' || q.status === 'executando' ? 'executar de novo' : 'executar'}</button>`}
          <button class="ghost small" data-qdel="${esc(q.id)}" title="tirar da fila">×</button></td></tr>`; }).join('')}
      </tbody></table></div>`;
  }
  function bindQueue(root) {
    const byQ = (id) => (S.queue || []).find((q) => q.id === id);
    // resume waiting rows after a reload of this page
    if (gameLink()) for (const q of S.queue || []) {
      if (q.status === 'aguardando item' && !waiting.has(q.id)) scheduleListRetry(q);
      if (q.action === 'cleanup' && q.status === 'limpeza agendada' && !waiting.has(q.id)) scheduleCleanup(q);
    }
    const rf = root.querySelector('#q-refresh'); if (rf) rf.onclick = async () => { rf.disabled = true; rf.textContent = 'lendo…'; const ok = await refreshMine(); if (!ok) alert('Não consegui ler seus anúncios pela aba do jogo.'); renderMine(); };
    root.querySelectorAll('[data-qadd]').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); addToQueue(b.dataset.qadd, +b.dataset.price); }));
    root.querySelectorAll('[data-qdel]').forEach((b) => (b.onclick = async () => { await saveQueue('remove', { id: b.dataset.qdel }); renderMine(); }));
    root.querySelectorAll('[data-qaction]').forEach((s) => (s.onchange = async () => { try { await saveQueue('update', { id: s.dataset.qaction, action: s.value }); } catch (e) { alert(e.message); } renderMine(); }));
    root.querySelectorAll('[data-qprice]').forEach((i) => (i.onchange = async () => { const v = Math.max(1, Math.round(+i.value || 0)); try { await saveQueue('update', { id: i.dataset.qprice, toPrice: v }); } catch (e) { alert(e.message); renderMine(); } }));
    root.querySelectorAll('[data-qsim]').forEach((b) => (b.onclick = () => runQueueItem(byQ(b.dataset.qsim), true)));
    root.querySelectorAll('[data-qrun]').forEach((b) => (b.onclick = () => runQueueItem(byQ(b.dataset.qrun), false)));
  }

  /* ---------------- trading lab (Comprar) ----------------
     Small, capped experiment: buy underpriced single gear pieces and relist them at fair value, to learn the real
     mechanics (how often the model is right, how long resale takes, what the margin is after the 5% fee).
     Limits (budget, max open positions, max price per item) are enforced by the server. Every purchase is confirmed. */
  const OPEN_T = (t) => !['vendido', 'cancelado', 'falhou'].includes(t.status);
  async function tradeUpdate(id, patch) { const r = await api('/api/trade', { op: 'update', id, patch }); const i = S.trades.findIndex((t) => t.id === id); if (i >= 0) S.trades[i] = r.trade; return r.trade; }
  const tradeTimers = new Map();
  function scheduleTradeRetry(t, attempt = 1) {
    clearTimeout(tradeTimers.get(t.id));
    if (attempt > 10) { tradeUpdate(t.id, { status: 'comprado', note: 'Comprado, mas não consegui anunciar em 15 min: colete no Correio e use "tentar anunciar".' }).then(renderLab).catch(() => {}); return; }
    tradeTimers.set(t.id, setTimeout(async () => {
      const cur = S.trades.find((x) => x.id === t.id);
      if (!cur || cur.status !== 'anunciando') return;
      const r = await sendCmd('list', { listingId: cur.listingId, nome: cur.nome, itemId: cur.itemId, refino: cur.refino, opcoes: cur.opcoes, cartas: cur.cartas, precoMinor: cur.targetPrice, mailKind: 'compra', allowNudge: !cur.nudged });
      if (r.nudge) { await trackNudge(r.nudge); await tradeUpdate(cur.id, { nudged: true }).catch(() => {}); }
      if (r.ok) { const ls = (r.steps || []).find((x) => x.step === 'anunciar'); await tradeUpdate(cur.id, { status: 'anunciado', newListingId: ls && ls.listingId, listedAt: Date.now(), note: '' }); await refreshMine(); renderLab(); }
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
    const t = res.trade; S.trades.unshift(t); renderLab();
    const r = await sendCmd('buy', { listingId: o.id, itemId: o.itemId, nome: o.nome, refino: o.refino, opcoes: o.opcoes, cartas: o.cartas, expectPrice: o.precoMinor, precoMinor: target, allowNudge: true });
    if (r.nudge) { await trackNudge(r.nudge); await tradeUpdate(t.id, { nudged: true }).catch(() => {}); }
    const bought = (r.steps || []).find((x) => x.step === 'comprar' && x.ok);
    const listed = (r.steps || []).find((x) => x.step === 'anunciar' && x.ok);
    const log = [{ at: Date.now(), ok: !!r.ok, lines: (r.steps || []).map(stepText), error: r.error || null }];
    if (r.ok && listed) await tradeUpdate(t.id, { status: 'anunciado', boughtAt: bought && bought.at, newListingId: listed.listingId, listedAt: Date.now(), log });
    else if (bought) { await tradeUpdate(t.id, { status: 'anunciando', boughtAt: bought.at, log, note: 'Comprado. Esperando o item chegar ao inventário para anunciar (tento a cada 90 s).' }); scheduleTradeRetry(S.trades.find((x) => x.id === t.id)); }
    else await tradeUpdate(t.id, { status: 'falhou', log, note: r.error || 'não comprado' });
    await refreshMine(); renderLab();
  }

  /* deal scanner alerts: open ones on top (with a buy button for single gear pieces), then how fast the rest vanished */
  function notifyDeals(deals) {
    try {
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
      const strong = deals.filter((d) => d.tier === 'A' || d.profit >= 300000); if (!strong.length) return;
      const best = strong[0];   // the server sends them best first
      new Notification(`RCI: ${strong.length} oferta(s)`, { body: `${best.nome}${best.qty > 1 ? ' x' + best.qty : ''} por ${zs(best.price)} · revenda ~${zs(best.resale)} · lucro ~${zs(best.profit)}`, tag: 'rci-deal' });
    } catch (e) {}
  }
  async function renderDeals() {
    const box = $('#lab-deals'); if (!box) return;
    const r = await api('/api/deals').catch(() => null);
    if (!r) { box.innerHTML = '<div class="empty">Sem resposta do servidor.</div>'; return; }
    const lab = S.settings.lab || {}, T = S.trades || [], link = gameLink();
    const mineIds = new Set(T.map((t) => t.listingId));
    const open = r.list.filter((d) => d.status === 'aberta' && Date.now() - d.at < 6 * 36e5 && !mineIds.has(d.id)).sort((x, y) => (y.score || y.profit) - (x.score || x.profit)).slice(0, 40);
    const gone = r.list.filter((d) => d.status === 'sumiu' && d.goneAt);
    const gMed = median(gone.map((d) => d.goneAt - d.at));
    const used = T.filter(OPEN_T).reduce((x, t) => x + (t.buyPrice || 0), 0), free = Math.max(0, lab.budget - used);
    const last = r.lastScan ? `Última leitura: ${dt(r.lastScan.at)} · ${r.lastScan.gear} equipamentos + ${r.lastScan.fung} cartas/consumíveis.` : 'O scanner ainda não rodou: abra pelo RCI Sync.';
    const why = (d) => d.kind === 'fung'
      ? `${d.qty} un. a partir de ${zs(d.price)} · média 3 dias ${zs(d.vwap)} · ${d.perDay} un/dia`
      : `${esc(d.how)}${d.cheapest ? ` (${zs(d.cheapest)}, ${d.rivals} rival${d.rivals === 1 ? '' : 'is'})` : ''}${d.fair ? ` · modelo ${zs(d.fair)}` : ''}`;
    box.innerHTML = `${open.length ? `<table><thead><tr><th>Item</th><th class="num">Pede</th><th class="num">Revenda ~</th><th class="num">Lucro após taxa</th><th class="num">Margem</th><th>Por quê</th><th class="num">Achado há</th><th></th></tr></thead><tbody>
      ${open.map((d, i) => `<tr><td class="click" data-item="${d.itemId}">${itemCell(d.nome, d.icone, d)}${d.qty > 1 ? ` <b>x${d.qty}</b>` : ''}</td><td class="num">${z(d.kind === 'fung' ? d.cost : d.price)}</td><td class="num">${z(d.resale)}${d.qty > 1 ? '/un' : ''}</td>
        <td class="num up">${z(d.profit)}</td><td class="num">${pct(d.roi)}</td><td class="small muted" style="max-width:360px;white-space:normal"><span class="chip ${d.tier === 'A' ? 'good' : 'warn'}" title="${d.tier === 'A' ? '2+ anúncios iguais ou melhores pedem mais: revender logo abaixo deles' : 'só o modelo de runas diz (ninguém vende igual): margem exigida maior'}">${d.tier === 'A' ? 'A · rivais' : 'B · modelo'}</span> ${why(d)}</td><td class="num">${dur(Date.now() - d.at)}</td>
        <td>${d.kind === 'gear' ? `<button class="btn primary small" data-dbuy="${i}" ${link && d.price <= Math.min(lab.maxPerItem, free) ? '' : 'disabled'} title="${d.price > Math.min(lab.maxPerItem, free) ? 'acima do limite do laboratório' : ''}">comprar</button>` : '<span class="small muted">comprar no jogo</span>'}</td></tr>`).join('')}</tbody></table>`
      : '<div class="empty">Nenhuma oferta aberta agora.</div>'}
      <p class="muted small">${last} ${gone.length ? `${gone.length} oferta(s) já sumiram do mercado, em mediana ${dur(gMed)} depois de achadas: é o tempo que outros compradores levam.` : ''} Equipamento: revenda = logo abaixo do rival igual ou melhor mais barato à venda agora. Cartas/consumíveis: anúncios 10%+ abaixo da média de venda dos últimos 3 dias, só a quantidade que o mercado absorve em ~6 h.</p>`;
    box.querySelectorAll('[data-dbuy]').forEach((b) => (b.onclick = () => { const d = open[+b.dataset.dbuy];
      buyCandidate({ id: d.id, itemId: d.itemId, nome: d.nome, icone: d.icone, refino: d.refino, opcoes: d.opcoes, cartas: d.cartas, unit: d.price, precoMinor: d.precoMinor, fair: d.resale }, niceDown(d.resale)); }));
  }

  /* ---------------- positions review (rules from the 2026-12-01 study) ----------------
     Each listed lab position: a cheaper equal-or-better rival on sale -> match it (0.97x its price); 48 h unsold with no
     cheaper rival -> cut 15%; 7 days since the buy -> exit. Below break-even (cost / 0.95) the panel asks instead of
     proposing. Rivals are read live from the game only when you click (one read per item, at most 10 items). Accepting a
     proposal puts the listing in the repricing queue (Vender), which cancels, collects and relists it and keeps the
     position linked to the new listing. */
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
    const box = $('#lab-review'); if (!box) return;
    const link = gameLink();
    if (ui.reviewWanted && link) {
      ui.reviewWanted = false;
      const T = (S.trades || []).filter((t) => t.status === 'anunciado').sort((a, b) => (a.listedAt || 0) - (b.listedAt || 0));
      const ids = [...new Set(T.map((t) => t.itemId))].slice(0, 10);   // oldest listings first
      box.innerHTML = `<div class="empty">Lendo os rivais de ${ids.length} itens no jogo…</div>`;
      const r = await sendCmd('peek', { itemIds: ids });
      ui.review = { at: Date.now(), live: (r && r.live) || {} };
    }
    const fresh = ui.review && Date.now() - ui.review.at < 30 * 60000;
    const rows = reviewPositions(fresh ? ui.review.live : null);
    const inQueue = new Set((S.queue || []).filter((q) => !/relistado|retirado|limpo|vendido|erro/.test(q.status)).map((q) => q.id));
    const todo = rows.filter((x) => x.act !== 'manter');
    const chip = { manter: 'good', igualar: 'warn', cortar: 'warn', sair: 'bad', decidir: 'bad' };
    box.innerHTML = `<p class="small muted" style="margin-top:0">${fresh ? `Rivais lidos no jogo há ${dur(Date.now() - ui.review.at)}.` : 'Rivais ainda não lidos: sem isso só as regras de tempo valem.'}
        ${link ? `<button class="ghost small" id="rev-read">revisar agora (lê até 10 itens no jogo)</button>` : '<span class="chip warn">sem ligação com o jogo</span>'}
        ${todo.length ? `· <b>${todo.length}</b> pede(m) ação` : '· nada a fazer'}</p>
      ${rows.length ? `<table><thead><tr><th>Item</th><th class="num">Custo</th><th class="num">Anunciado a</th><th class="num">Há</th><th class="num">Rival mais barato</th><th>Proposta</th><th></th></tr></thead><tbody>
      ${rows.map((x, i) => `<tr><td class="click" data-item="${x.t.itemId}">${itemCell(x.t.nome, x.t.icone, x.t)}</td><td class="num">${z(x.t.buyPrice)}</td><td class="num">${z(x.price)}</td><td class="num">${dur(x.age)}</td>
        <td class="num">${x.cheapest != null ? z(x.cheapest) + ` <span class="muted small">(${x.rivals})</span>` : x.rivals === 0 ? '—' : '?'}</td>
        <td><span class="chip ${chip[x.act]}">${x.act}${x.to ? ' → ' + z(x.to) : ''}</span><div class="small muted" style="max-width:300px;white-space:normal">${esc(x.why)}${x.act === 'decidir' ? ` · piso (custo) ${z(x.floor)}` : ''}</div></td>
        <td>${x.to && x.act !== 'manter' ? (inQueue.has(x.t.newListingId) ? '<span class="small muted">na fila</span>' : `<button class="btn primary small" data-rev="${i}">pôr na fila</button>`) : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">Nenhuma posição anunciada.</div>'}
      <p class="muted small">Regras do estudo de 01/12: igualar 0,97× o rival igual ou melhor mais barato; 48 h sem vender → −15%; 7 dias → sair. "Pôr na fila" manda para a Fila de reprecificação (aba Vender), onde você executa.</p>`;
    const rb = $('#rev-read'); if (rb) rb.onclick = () => { ui.reviewWanted = true; renderReview(); };
    box.querySelectorAll('[data-rev]').forEach((b) => (b.onclick = async () => {
      const x = rows[+b.dataset.rev], t = x.t;
      await saveQueue('add', { id: t.newListingId, nome: t.nome, itemId: t.itemId, refino: t.refino || 0, opcoes: t.opcoes || [], cartas: t.cartas || [], quantidade: 1, icone: t.icone,
        fromPrice: x.price, toPrice: x.to, action: 'reprice', status: 'na fila', log: [] }).catch((e) => alert(e.message));
      renderReview();
    }));
  }

  /* decision map: the autopilot in the middle, its four branches around it, each with its rules as "if -> then"
     steps and live numbers from today's log; a branch that acted in the last cycle glows */
  function autoMap(r) {
    const c = r.cfg, lab = S.settings.lab || {};
    if (!document.getElementById('amap-css')) {
      const st = document.createElement('style'); st.id = 'amap-css';
      st.textContent = `.amap{position:relative;display:grid;grid-template-columns:1fr minmax(150px,.6fr) 1fr;grid-template-rows:auto auto auto;gap:14px 18px;margin:10px 0 4px}
.amap svg{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:0}
.amap svg line{stroke:#c9a24a66;stroke-width:2;stroke-dasharray:5 5;vector-effect:non-scaling-stroke}
.amap svg line.hot{stroke:#e7c46a;stroke-dasharray:none;animation:amapflow 1.2s linear infinite}
@keyframes amapflow{to{stroke-dashoffset:-20}}
.amap .core{grid-column:2;grid-row:2;align-self:center;justify-self:center;z-index:1;text-align:center;padding:14px 16px;border-radius:50%;width:150px;height:150px;display:grid;place-content:center;
  background:radial-gradient(circle at 50% 35%,#2a2412,#14161b);border:2px solid #c9a24a;box-shadow:0 0 24px #c9a24a33}
.amap .core b{font-size:15px;color:#e7c46a}.amap .core small{display:block;color:#aaa;font-size:11px;margin-top:4px;line-height:1.35}
.amap .br{z-index:1;background:#ffffff08;border:1px solid #ffffff1c;border-radius:12px;padding:10px 12px;min-width:0}
.amap .br.hot{border-color:#e7c46a;box-shadow:0 0 0 1px #e7c46a55,0 0 18px #e7c46a22}
.amap .br h4{margin:0 0 6px;font-size:13px;display:flex;justify-content:space-between;gap:8px}.amap .br h4 span{font-weight:400;color:#e7c46a;font-size:12px}
.amap .st{display:flex;gap:6px;align-items:baseline;font-size:12px;line-height:1.35;margin:3px 0}
.amap .st i{font-style:normal;color:#8a877f;flex:0 0 auto}.amap .st .t{color:#7fd49a}.amap .st .no{color:#ff8a7a}
.amap .tl{grid-column:1;grid-row:1}.amap .tr{grid-column:3;grid-row:1}.amap .bl{grid-column:1;grid-row:3}.amap .brr{grid-column:3;grid-row:3}
@media (max-width:760px){.amap{grid-template-columns:1fr}.amap svg{display:none}.amap .core,.amap .tl,.amap .tr,.amap .bl,.amap .brr{grid-column:1;grid-row:auto;justify-self:stretch;width:auto;height:auto;border-radius:12px}}`;
      document.head.appendChild(st);
    }
    const d0 = new Date(); d0.setUTCHours(0, 0, 0, 0);
    const done = r.log.filter((e) => e.kind === 'feito' && e.at >= d0.getTime()).flatMap((e) => (e.results || []).filter((x) => x.ok));
    const n = (t) => done.filter((x) => x.type === t).length;
    const last = r.log.find((e) => e.kind !== 'plano' && e.kind !== 'ajuste') || {}, lastActs = last.actions || last.results || [];
    const hot = (types) => lastActs.some((x) => types.includes(x.type)) && Date.now() - (last.at || 0) < 2 * 36e5;
    const st = (i, then) => `<div class="st"><i>${i}</i><span>${then}</span></div>`;
    const state = !c.on ? 'desligado' : c.dry ? 'só simulando' : 'ligado';
    return `<div class="amap">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none"><line x1="50" y1="50" x2="20" y2="18" class="${hot(['buy', 'listbuy']) ? 'hot' : ''}"/><line x1="50" y1="50" x2="80" y2="18" class="${hot(['reprice', 'pull']) ? 'hot' : ''}"/><line x1="50" y1="50" x2="20" y2="82" class="${hot(['list']) ? 'hot' : ''}"/><line x1="50" y1="50" x2="80" y2="82"/></svg>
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

  /* autopilot card: on/off, simulation, limits, and every plan/action it logged */
  async function renderAuto() {
    const box = $('#lab-auto'); if (!box) return;
    const r = await api('/api/auto').catch(() => null);
    if (!r) { box.innerHTML = '<div class="empty">Sem resposta do servidor.</div>'; return; }
    const c = r.cfg, flags = Object.values(r.flags || {});
    const kind = { simulado: 'warn', plano: '', feito: 'good' };
    const actTxt = (a) => `${{ reprice: 'baixar', list: 'anunciar', pull: 'retirar', buy: 'comprar', listbuy: 'anunciar compra' }[a.type] || a.type} ${esc(a.nome || '')}${a.to ? ' a ' + z(a.to) : ''}${a.from ? ' (era ' + z(a.from) + ')' : ''}${a.ok === false ? ' ✖ ' + esc(a.error || '') : a.ok ? ' ✔' : ''}${a.why ? ` <span class="muted">· ${esc(a.why)}</span>` : ''}`;
    box.innerHTML = `<div class="toolbar" style="gap:8px;flex-wrap:wrap">
        <span class="chip ${c.on ? (c.dry ? 'warn' : 'good') : ''}">${c.on ? (c.dry ? 'ligado · só simulação' : 'ligado') : 'desligado'}</span>
        <button class="btn ${c.on && !c.dry ? '' : 'primary'} small" data-auto-set="${c.on && !c.dry ? 'off' : 'on'}">${c.on && !c.dry ? 'desligar' : 'ligar de verdade'}</button>
        <button class="ghost small" data-auto-set="${c.on && c.dry ? 'off' : 'dry'}">${c.on && c.dry ? 'parar simulação' : 'só simular'}</button>
        <span class="muted small">a cada ~${c.everyMin} min · até ${c.maxReprice} cortes e ${c.maxList} anúncios novos por vez · máx. ${c.maxDay} ações/dia (hoje ${r.today}) · deixa ${c.keepFree} vagas livres · ${flags.filter((f) => f === 'manter').length} item(ns) marcado(s) "manter"</span></div>
      ${autoMap(r)}
      <p class="muted small">Marque itens na Mochila clicando na etiqueta (automático → manter → vender → NPC). Ligar/desligar vale a partir do próximo ciclo.</p>
      ${r.log.length ? `<table><tbody>${r.log.slice(0, 15).map((e) => `<tr><td class="num small" style="white-space:nowrap">${dt(e.at)}</td><td><span class="chip ${kind[e.kind] || ''}">${e.kind}</span></td>
        <td class="small" style="white-space:normal">${(e.actions || e.results || []).map(actTxt).join('<br>') || (e.text ? esc(e.text) : '<span class="muted">nada a fazer</span>')}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">Ainda não rodou.</div>'}`;
    box.querySelectorAll('[data-auto-set]').forEach((b) => (b.onclick = async () => {
      const m = b.dataset.autoSet;
      const next = { ...c, on: m !== 'off', dry: m === 'dry' };
      if (m === 'on' && !confirm('Ligar o piloto automático de verdade?\n\nEle vai baixar preços e anunciar itens da sua mochila sozinho, seguindo as regras acima, até ' + c.maxDay + ' ações por dia. Itens travados, as Moedas de MVP e o que você marcar "manter" nunca são tocados. Nada é comprado.\n\nVale a partir do próximo clique no RCI Sync.')) return;
      const r2 = await api('/api/settings', { auto: next }); S.settings = r2.settings; renderAuto();
    }));
  }

  async function renderLab() {
    const v = $('#view-lab');
    const lab = S.settings.lab || {};
    const T = S.trades || [];
    const open = T.filter(OPEN_T), closed = T.filter((t) => t.status === 'vendido');
    const used = open.reduce((x, t) => x + (t.buyPrice || 0), 0), free = Math.max(0, lab.budget - used);
    const realized = closed.reduce((x, t) => x + (t.profit || 0), 0);
    const hold = median(closed.filter((t) => t.listedAt && t.soldAt).map((t) => t.soldAt - t.listedAt));
    const link = gameLink();
    for (const t of T) if (t.status === 'anunciando' && link && !tradeTimers.has(t.id)) scheduleTradeRetry(t);
    v.innerHTML = `
      <div class="toolbar"><h2 style="margin:0">Comprar: laboratório de revenda</h2><span class="grow"></span>
        ${link ? '<span class="chip good">ligado ao jogo</span>' : '<span class="chip warn">sem ligação com o jogo: abra pelo RCI Sync</span>'}</div>
      <p class="muted small">Um experimento pequeno e com teto: compra peças com runas que estão bem abaixo do valor justo e anuncia de novo, para medir na prática se o modelo acerta, quanto tempo a revenda leva e qual a margem depois da taxa de 5%. Só peças únicas (quantidade 1). Cada compra pede confirmação, e o preço é conferido de novo na hora (se mudou, não compra). Os limites abaixo são aplicados pelo servidor.</p>
      <div class="tiles">
        <div class="tile"><div class="k">Orçamento em uso</div><div class="v">${zs(used)} / ${zs(lab.budget)}</div><div class="s">livre: ${z(free)}</div></div>
        <div class="tile"><div class="k">Posições abertas</div><div class="v">${open.length} / ${lab.maxPositions}</div></div>
        <div class="tile"><div class="k">Lucro realizado</div><div class="v ${realized > 0 ? 'up' : realized < 0 ? 'down' : ''}">${z(realized)}</div><div class="s">${closed.length} revenda(s)</div></div>
        <div class="tile"><div class="k">Tempo mediano até vender</div><div class="v">${dur(hold)}</div></div>
      </div>
      <h3>Piloto automático</h3>
      <div id="lab-auto" class="card"><div class="empty">Carregando…</div></div>
      <h3>Revisar posições</h3>
      <div id="lab-review" class="card" style="overflow:auto"><div class="empty">Carregando…</div></div>
      <h3>Posições</h3>
      <div class="card" style="overflow:auto">${T.length ? `<table><thead><tr><th>Item</th><th class="num">Comprado</th><th class="num">Anunciado a</th><th>Situação</th><th class="num">Resultado</th><th class="num">Desde</th><th></th></tr></thead><tbody>
        ${T.map((t) => `<tr><td class="click" data-item="${t.itemId}">${itemCell(t.nome, t.icone, t)}</td><td class="num">${z(t.buyPrice)}</td><td class="num">${z(t.targetPrice)}</td>
          <td><span class="chip ${t.status === 'vendido' ? 'good' : t.status === 'falhou' ? 'bad' : 'warn'}">${esc(t.status)}</span>${t.note ? `<div class="small muted" style="max-width:340px;white-space:normal">${esc(t.note)}</div>` : ''}</td>
          <td class="num ${t.profit > 0 ? 'up' : t.profit < 0 ? 'down' : ''}">${t.status === 'vendido' ? z(t.profit) : '–'}</td><td class="num">${dur(Date.now() - t.openedAt)}</td>
          <td>${t.status === 'comprado' ? `<button class="ghost small" data-tretry="${esc(t.id)}" ${link ? '' : 'disabled'}>tentar anunciar</button>` : ''}</td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">Nenhuma compra ainda.</div>'}</div>
      <h3>Ofertas do scanner <span class="muted small">(relê os itens mais negociados a cada ${S.settings.scanMin || 10} min)</span>
        <button class="ghost small" id="deal-bell">${typeof Notification !== 'undefined' && Notification.permission === 'granted' ? '🔔 avisos ligados' : '🔔 ligar avisos'}</button></h3>
      <div id="lab-deals" class="card"><div class="empty">Carregando…</div></div>
      <h3>Candidatos agora</h3>
      <div id="lab-cands" class="card"><div class="empty">Carregando…</div></div>
      <details><summary class="muted small">Limites do laboratório</summary><div class="card"><div class="form">
        <label>Orçamento total (zeny)</label><input type="number" id="l-budget" value="${lab.budget}"><span class="muted small">Soma do que está comprado e ainda não vendeu.</span>
        <label>Máximo de posições abertas</label><input type="number" id="l-max" value="${lab.maxPositions}"><span></span>
        <label>Preço máximo por item</label><input type="number" id="l-per" value="${lab.maxPerItem}"><span></span>
        <label>Giro mínimo do item</label><input type="number" step="0.05" id="l-st" value="${lab.minSellThrough}"><span class="muted small">vendas ÷ (vendas + anúncios); 0,3 = 30%</span>
        <label>Margem mínima (%)</label><input type="number" id="l-mg" value="${lab.minMarginPct}"><span class="muted small">lucro depois da taxa ÷ preço de compra</span>
        <label>Procura mínima das runas</label><input type="number" step="0.05" id="l-rd" value="${lab.minRuneDemand ?? 0.4}"><span class="muted small">0,4 = pelo menos 40% do estoque com essa runa não está parado há 3+ dias</span>
        <label>Idade máxima do anúncio (h)</label><input type="number" id="l-age" value="${lab.maxAgeHours ?? 24}"><span class="muted small">só anúncios recentes (os parados há dias costumam ter um motivo)</span>
      </div><p><button class="btn primary" id="l-save">Salvar limites</button></p></div></details>`;
    $('#l-save').onclick = async () => { const r = await api('/api/settings', { lab: { budget: +$('#l-budget').value, maxPositions: +$('#l-max').value, maxPerItem: +$('#l-per').value, minSellThrough: +$('#l-st').value, minMarginPct: +$('#l-mg').value, maxAgeHours: +$('#l-age').value, minRuneDemand: +$('#l-rd').value } }); S.settings = r.settings; renderLab(); };
    $('#deal-bell').onclick = async () => { if (typeof Notification !== 'undefined') await Notification.requestPermission(); renderLab(); };
    renderDeals();
    renderReview();
    renderAuto();
    v.querySelectorAll('[data-tretry]').forEach((b) => (b.onclick = async () => { const t = S.trades.find((x) => x.id === b.dataset.tretry); await tradeUpdate(t.id, { status: 'anunciando', note: 'tentando anunciar…' }); scheduleTradeRetry({ ...t, status: 'anunciando' }); setTimeout(() => {}, 0); renderLab(); }));
    // candidates
    const ops = await api('/api/opportunities').catch(() => []);
    // a "bargain" that has been sitting unsold for days is almost never a real bargain: only fresh listings
    const maxAge = (lab.maxAgeHours ?? 24) * 36e5;
    const cands = ops.filter((o) => (o.qtd || 1) === 1 && o.unit <= Math.min(lab.maxPerItem, free) && o.sellThrough >= lab.minSellThrough && o.confidence !== 'baixa' && !T.some((t) => t.listingId === o.id && OPEN_T(t))
        && (!o.criadaEm || Date.now() - o.criadaEm <= maxAge)
        && (o.runeDemand == null || o.runeDemand >= (lab.minRuneDemand ?? 0.4)))
      // resale target = the lower of the model's fair value and what the item REALLY sold for on average (7 days):
      // the lab is for learning real mechanics, so it doesn't bet on the model's optimism
      .map((o) => { const real = byId.get(o.itemId)?.media7DiasMinor || null; const target = niceDown(real ? Math.min(o.fair, real) : o.fair); const profit = target * FEE - o.unit; return { ...o, real, target, profitT: profit, margin: profit / o.unit }; })
      .filter((o) => o.margin * 100 >= lab.minMarginPct)
      .sort((a, b) => b.profitT * b.sellThrough - a.profitT * a.sellThrough).slice(0, 25);
    // the list comes from the last rune study (hours old): ask the game which of these are still for sale, at this price
    // checking the game costs one read per item: only when asked (button below), at most 10 items, reused for 10 min
    let checked = false;
    if (link && cands.length && ui.peekWanted) {
      ui.peekWanted = false;
      $('#lab-cands').innerHTML = '<div class="empty">Conferindo no jogo quais ainda estão à venda…</div>';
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
    $('#lab-cands').innerHTML = cands.length ? `<table><thead><tr><th>Item</th><th class="num">Pede</th><th class="num">Anunciar a</th><th class="num">Lucro após taxa</th><th class="num">Margem</th><th class="num">Giro</th><th class="num">Revenda ~</th><th class="num" title="há quanto tempo este anúncio está à venda sem ninguém comprar">Anunciado há</th><th class="num" title="procura da melhor runa da peça neste slot: parte do estoque com ela que NÃO está parada há 3+ dias">Procura das runas</th><th>Base do valor</th><th></th></tr></thead><tbody>
      ${cands.map((o, i) => `<tr><td class="click" data-item="${o.itemId}">${itemCell(o.nome || '#' + o.itemId, o.icone, o)}</td><td class="num">${z(o.unit)}</td><td class="num">${z(o.target)}</td>
        <td class="num up">${z(o.profitT)}</td><td class="num">${pct(o.margin)}</td><td class="num">${pct(o.sellThrough, false)}</td><td class="num">${o.h0 ? dur(DAY / o.h0) : '–'}</td><td class="num">${o.criadaEm ? dur(Date.now() - o.criadaEm) : '–'}</td><td class="num ${o.runeDemand < 0.5 ? 'down' : o.runeDemand > 0.7 ? 'up' : ''}">${o.runeDemand == null ? '–' : pct(o.runeDemand, false)}</td>
        <td class="small muted">${o.real && o.target <= o.real ? `média real de venda (${zs(o.real)})` : 'modelo · ' + o.confidence}<div>justo do modelo: ${zs(o.fair)}</div></td>
        <td><button class="btn primary small" data-buy="${i}" ${link && !full ? '' : 'disabled'}>comprar</button></td></tr>`).join('')}</tbody></table>
      <p class="small ${checked ? 'up' : 'down'}">${checked ? `✓ Conferido no jogo há ${dur(Date.now() - ui.peek.at)}${cands.some((o) => o.unchecked) ? ' (os marcados "?" não foram conferidos)' : ''}.` : '⚠ Ainda não conferido no jogo: podem já ter sido vendidos.'}
        ${link ? '<button class="ghost small" id="lab-peek">conferir no jogo (até 10 itens)</button>' : ''}</p>
      <p class="muted small">Filtrado pelos seus limites: só peças únicas até ${z(Math.min(lab.maxPerItem, free))}, giro ≥ ${pct(lab.minSellThrough, false)}, margem ≥ ${lab.minMarginPct}%, anunciado há no máximo ${lab.maxAgeHours ?? 24} h (pechincha que ninguém comprou em dias quase nunca é pechincha). Margens muito altas são suspeitas: confira as runas no jogo. "Anunciar a" = o menor entre o valor justo do modelo e a média real de venda do item nos últimos 7 dias (conservador de propósito).</p>`
      : `<div class="empty">Nenhum candidato dentro dos limites agora${full ? ' (limite de posições atingido)' : ''}. Os candidatos vêm do estudo de runas do último sync.</div>`;
    $('#lab-cands').querySelectorAll('[data-buy]').forEach((b) => (b.onclick = () => buyCandidate(cands[+b.dataset.buy], cands[+b.dataset.buy].target)));
    const pk = $('#lab-peek'); if (pk) pk.onclick = () => { ui.peekWanted = true; renderLab(); };
  }

  /* ---------------- item drawer ---------------- */
  async function openItem(id) {
    if (!id) return;
    const d = await api('/api/item/' + id);
    const row = d.items.find((i) => i.moeda === 'ZENY') || d.items[0] || byId.get(Number(id)) || {};
    const mine = S.listings.filter((l) => String(l.itemId) === String(id) && l.status === 'ATIVA');
    const det = d.details.sort((a, b) => a.refino - b.refino)[0];
    const watch = S.settings.watch || {};
    const hist = Object.entries(d.history || {}).map(([dia, h]) => ({ t: new Date(dia + 'T12:00:00').getTime(), ...h })).sort((a, b) => a.t - b.t);
    const ser = Object.values(d.series || {})[0] || [];
    const myUnits = new Set(mine.map((l) => Math.round(l.precoMinor / (l.quantidade || 1))));
    $('#drawer-body').innerHTML = `
      <div class="item" style="font-size:18px">${icon(row.icone)}<div><b>${esc(row.nome || '#' + id)}</b> <span class="muted small">#${id} · ${esc(row.categoria || '')} ${esc(row.tipo || '')}</span></div>
        <button class="star ${watch[id] ? 'on' : ''}" data-star="${id}" style="font-size:20px">★</button></div>
      <div class="tiles" style="margin-top:12px">
        <div class="tile"><div class="k">Menor preço</div><div class="v">${z(row.menorUnitarioMinor)}</div></div>
        <div class="tile"><div class="k">Média 7d</div><div class="v">${z(row.media7DiasMinor)}</div></div>
        <div class="tile"><div class="k">Último negócio</div><div class="v">${z(det?.ficha?.ultimoPrecoMinor)}</div><div class="s">${dt(det?.ficha?.ultimaNegociacaoEm)}</div></div>
        <div class="tile"><div class="k">Em estoque</div><div class="v">${z(det?.resumo?.emEstoque ?? det?.ficha?.emEstoque)}</div><div class="s">${row.anuncios ?? '–'} anúncios${det?.resumo?.especiais ? ` · ${det.resumo.especiais} com runa/carta` : ''}</div></div>
        <div class="tile"><div class="k">Vendas 7d</div><div class="v">${row.vendas7Dias ?? '–'}</div><div class="s">${det?.resumo?.totalDeNegociacoes ?? row.negociacoes ?? '–'} negócios no total</div></div>
      </div>
      ${det?.variacoes?.length ? `<div class="card" style="overflow:auto"><h3 style="margin-top:0">Sem runas, por refino</h3><table><thead><tr><th>Refino</th><th class="num">Preço base</th><th class="num">Média 7d</th><th class="num">Estoque</th><th class="num">Anúncios</th><th class="num">Negócios</th><th class="num">Variação</th></tr></thead><tbody>
        ${det.variacoes.map((x) => `<tr><td>+${x.refino}</td><td class="num">${z(x.precoBaseMinor)}</td><td class="num">${z(x.media7DiasMinor)}</td><td class="num">${z(x.estoque)}</td><td class="num">${x.anuncios ?? '–'}</td><td class="num">${x.negociacoes ?? '–'}</td><td class="num">${x.variacaoPercentual == null ? '–' : x.variacaoPercentual + '%'}</td></tr>`).join('')}</tbody></table></div>` : ''}
      ${mine.length ? `<div class="card"><b>Seus anúncios deste item:</b> ${mine.map((l) => `${z(l.precoMinor / (l.quantidade || 1))}/un${l.quantidade > 1 ? ' x' + l.quantidade : ''}${l.refino ? ' +' + l.refino : ''}`).join(' · ')}</div>` : ''}
      <div class="card"><h3 style="margin-top:0">Preço médio por dia, versão sem runas <span class="muted small">(faixa = mínimo a máximo do dia, dados do jogo, 30 dias acumulando a cada sync)</span></h3><div id="ch-hist"></div></div>
      <div class="card"><h3 style="margin-top:0">Menor anúncio em cada sync seu</h3><div id="ch-ser"></div></div>
      <div class="grid2">
        <div class="card" style="overflow:auto"><h3 style="margin-top:0">Livro de ofertas (vendedores)${det && det.refino ? ' +' + det.refino : ''}</h3>
          ${det?.vendedores?.length ? `<table><thead><tr><th class="num">Preço un.</th><th class="num">Quantidade</th><th></th></tr></thead><tbody>${det.vendedores.map((x) => `<tr><td class="num">${z(x.precoUnitarioMinor)}</td><td class="num">${z(x.quantidade)}</td><td>${myUnits.has(Math.round(x.precoUnitarioMinor)) ? '<span class="chip good">seu preço</span>' : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">Sem detalhes ainda. Favorite (★) e rode o sync.</div>'}
          ${det?.compradores?.length ? `<h3>Compradores (pré-compra)</h3><table><tbody>${det.compradores.map((x) => `<tr><td class="num">${z(x.precoUnitarioMinor)}</td><td class="num">${z(x.quantidade)}</td></tr>`).join('')}</tbody></table>` : ''}
        </div>
        <div class="card" style="overflow:auto"><h3 style="margin-top:0">Anúncios</h3>
          ${det?.anuncios?.length ? `<table><thead><tr><th class="num">Un.</th><th class="num">Qtd</th><th>Refino / cartas / runas</th><th class="num">Desde</th><th></th></tr></thead><tbody>
          ${[...det.anuncios].sort((a, b) => unitOf(a) - unitOf(b)).map((a) => `<tr><td class="num">${z(unitOf(a))}</td><td class="num">${a.qtd}</td><td class="small">${a.refino ? '+' + a.refino : ''} ${esc(cardsText(a.cartas))} ${esc(optText(a.opcoes))}</td><td class="num">${dur(Date.now() - a.criadaEm)}</td><td>${a.minha ? '<span class="chip good">seu</span>' : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">–</div>'}
          <p class="muted small">Atualizado ${det ? dt(det.at) : '–'}</p></div>
      </div>`;
    $('#drawer').hidden = false;
    Charts.line($('#ch-hist'), hist.map((h) => ({ t: h.t, v: h.media, tip: `<b>${new Date(h.t).toLocaleDateString('pt-BR')}</b><br>média ${z(h.media)}<br><span class="muted">mín ${z(h.min)} · máx ${z(h.max)} · ${h.unidades} un. em ${h.vendas} vendas</span>` })), { band: hist.map((h) => ({ t: h.t, lo: h.min, hi: h.max })) });
    Charts.line($('#ch-ser'), ser.map((p) => ({ t: p.at, v: p.min, tip: `<b>${dt(p.at)}</b><br>menor ${z(p.min)}<br><span class="muted">média 7d ${z(p.avg7)} · ${p.anuncios ?? '–'} anúncios</span>` })), { fmtDate: (t) => new Date(t).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) });
  }

  /* ---------------- csv ---------------- */
  function downloadCsv(name, head, rows) {
    const q = (v) => { const s = String(v ?? ''); return /[",;\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const blob = new Blob(['﻿' + [head, ...rows].map((r) => r.map(q).join(';')).join('\n')], { type: 'text/csv' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  /* ---------------- events ---------------- */
  const SUBS = ['runes', 'strategy', 'brief'];
  function showSub(sub) {
    document.querySelectorAll('#subnav button').forEach((b) => b.classList.toggle('on', b.dataset.sub === sub));
    document.querySelectorAll('#view-analysis .sub').forEach((d) => d.classList.toggle('on', d.id === 'view-' + sub));
    ui.sub = sub;
    if (S) ({ runes: () => renderRunes(), strategy: renderStrategy, brief: () => renderBrief() })[sub]?.();
  }
  function show(view) {
    if (SUBS.includes(view)) { show('analysis'); showSub(view); return; }
    if (view === 'sales') view = 'overview';
    document.querySelectorAll('#nav button').forEach((b) => b.classList.toggle('on', b.dataset.view === view));
    document.querySelectorAll('.view').forEach((s) => s.classList.toggle('on', s.id === 'view-' + view));
    // charts measure their container, so redraw the one that just became visible
    if (S) ({ overview: () => { renderOverview(); renderSales(); }, mine: renderMine, lab: () => renderLab(), analysis: () => showSub(ui.sub || 'runes') })[view]?.();
  }
  $('#nav').onclick = (e) => { const b = e.target.closest('button[data-view]'); if (b) show(b.dataset.view); };
  $('#subnav').onclick = (e) => { const b = e.target.closest('button[data-sub]'); if (b) showSub(b.dataset.sub); };
  document.addEventListener('click', async (e) => {
    const star = e.target.closest('[data-star]');
    if (star) { e.stopPropagation(); await toggleWatch(star.dataset.star); star.classList.toggle('on'); return; }
    const go = e.target.closest('[data-go]'); if (go) { e.preventDefault(); show(go.dataset.go); return; }
    const tg = e.target.closest('[data-target]'); if (tg) { localStorage.rciTarget = tg.dataset.target; renderMine(); return; }
    const pat = e.target.closest('[data-pat]'); if (pat) { localStorage.rciPatience = pat.dataset.pat; ui.sim.H = null; renderMine(); renderOverview(); return; }
    const sim = e.target.closest('[data-sim]'); if (sim) { e.stopPropagation(); ui.sim.id = sim.dataset.sim; ui.sim.custom = null; show('strategy'); return; }
    const tr = e.target.closest('[data-item]'); if (tr && tr.dataset.item && !e.target.closest('#drawer')) openItem(tr.dataset.item);
  });
  $('#drawer-x').onclick = () => ($('#drawer').hidden = true);
  $('#drawer').onclick = (e) => { if (e.target.id === 'drawer') $('#drawer').hidden = true; };
  addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#drawer').hidden = true; });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && S) load().catch(() => {}); });
  let rz; addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(render, 200); });

  /* ---------------- sync receiver (opened by the RCI Sync bookmark) ---------------- */
  // the nonce survives a reload of this tab, so the watch mode keeps delivering
  const qs = new URLSearchParams(location.search);
  const boot = qs.get('boot');   // opened by the loader bookmark: send it the current sync code first
  const nonce = qs.get('sync') || boot || (window.opener ? sessionStorage.rciNonce : null);
  const resumed = !qs.get('sync') && !boot;
  if (nonce) sessionStorage.rciNonce = nonce;
  async function startSyncReceiver() {
    const log = (t) => { const p = $('#sync-log'); p.textContent += (p.textContent ? '\n' : '') + t; p.scrollTop = 1e9; };
    $('#syncbar').hidden = false;
    $('#sync-close').onclick = () => ($('#syncbar').hidden = true);
    history.replaceState(null, '', '/');
    if (!window.opener) { log('Esta aba não foi aberta pelo botão RCI Sync. Use o botão na aba do jogo.'); return; }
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
        log(`Vigia ${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}: ${n} vendas detectadas, ${m} com runas identificadas.`);
        $('#sync-title').textContent = 'Vigia ativa';
        queue.then(() => load());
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
          if ($('#view-lab').classList.contains('on')) renderDeals();
        }).catch((err) => log('Erro no scanner: ' + err.message));
      }
      // autopilot: plan requests go to the server and the answer straight back to the game tab; results are logged
      else if (kind === 'auto') {
        api('/api/auto/plan', payload).then((plan) => e.source && e.source.postMessage({ rci: 'auto', nonce, reqId: payload.reqId, plan }, GAME_ORIGIN))
          .catch((err) => log('Erro no piloto automático: ' + err.message));
      }
      else if (kind === 'auto-report') {
        api('/api/auto/report', payload).then(() => { log(`Piloto: ${(payload.results || []).filter((r) => r.ok).length} ação(ões) feita(s).`); if ($('#view-lab').classList.contains('on')) renderLab(); }).catch(() => {});
      }
      // island Ajustes: the server validates, saves and answers with the fresh plan, which goes straight back to the game
      else if (kind === 'island-cfg') {
        api('/api/island', payload).then((r) => { e.source && e.source.postMessage({ rci: 'cfg', nonce, plan: r.plan }, GAME_ORIGIN); log('Ajustes mudados na ilha do jogo.'); if ($('#view-lab').classList.contains('on')) renderLab(); })
          .catch((err) => log('Erro ao salvar ajustes: ' + err.message));
      }
      else if (kind === 'bag-flag') api('/api/flags', payload).catch((err) => log('Erro ao marcar item: ' + err.message));
      else if (kind === 'npc-prices') api('/api/npc', payload).then((r) => r.learned && log(`Preços de NPC aprendidos: ${r.learned} itens (total ${r.total}).`)).catch(() => {});
      else if (kind === 'error') { $('#sync-title').textContent = 'Sync falhou'; log('✖ ' + payload.message); }
      else if (kind === 'done') {
        summary = payload;
        post({ kind: 'sync-done', summary });
        queue.then(async () => { $('#sync-title').textContent = (S?.plan?.watchMin > 0 ? 'Sync completo ✓ · vigia ligada (deixe esta aba aberta)' : 'Sync completo ✓'); await load(); });
      }
    });
    if (resumed) { $('#sync-title').textContent = 'Vigia: aguardando o próximo ciclo'; log('Painel recarregado: continuo recebendo a vigia do jogo (se ela ainda estiver ligada lá).'); return; }
    const st = S || (await api('/api/state'));
    if (boot) {
      const code = await (await fetch('/sync.js', { cache: 'no-store' })).text();
      window.opener.postMessage({ rci: 'code', nonce, code }, GAME_ORIGIN);
      log('Código atualizado enviado para a aba do jogo.');
    }
    // repeat "ready" briefly until the game answers (the code may still be starting)
    let heard = false;
    addEventListener('message', (e) => { if (e.origin === GAME_ORIGIN && e.data && e.data.nonce === nonce && e.data.rci === 'data') heard = true; });
    for (const ms of [0, 700, 1500, 3000, 6000]) setTimeout(() => { if (!heard && window.opener && !window.opener.closed) window.opener.postMessage({ rci: 'ready', nonce, plan: st.plan }, GAME_ORIGIN); }, ms);
    log('Painel pronto, recebendo dados do jogo…');
    if (st.plan.watchMin > 0) {
      // give the watch mode the last study as its starting picture of every runed listing
      try { const study = await api('/api/study/latest'); if (study.at) window.opener.postMessage({ rci: 'seed', nonce, study }, GAME_ORIGIN); } catch (e) {}
    }
  }

  load().then(() => { if (nonce) startSyncReceiver(); }).catch((e) => { document.querySelector('main').innerHTML = `<div class="card">Erro carregando dados: ${esc(e.message)}</div>`; });
})();
