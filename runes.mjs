// Rune study storage, vanished-listing tracking, model fitting and the sell-time calibration.
import fs from 'node:fs';
import path from 'node:path';
import { fitModels, fairValue, slotOf, logistic, optKey, atLeastAsGood, optType, optVal } from './model.mjs';

const DAY = 864e5;
const FEE = 0.95;

export function createRunes({ DATA, load, save, getItems, getListings, getDetails, getTape, getEvents }) {
  const DIR = path.join(DATA, 'runes');
  fs.mkdirSync(DIR, { recursive: true });
  const studies = load('studies', []);            // [{id, at, items, listings, gone, sales}]
  let gone = load('gone', []);                     // vanished listings with sale probability
  let calibSamples = load('calib', []);            // [{x, y, days}] for the price -> sell-rate fit
  let pending = null;
  let models = {}, calib = null, level = { factor: 1, n: 0 };

  const readStudy = (id) => { try { return JSON.parse(fs.readFileSync(path.join(DIR, id + '.json'), 'utf8')); } catch { return null; } };
  let latest = studies.length ? readStudy(studies.at(-1).id) : null;

  const meta = (itemId) => getItems()[itemId + '|ZENY'] || null;
  const slotFor = (itemId) => { const m = meta(itemId); return m ? slotOf(m.tipo, m.categoria) : null; };
  const unit = (l) => l.precoMinor / Math.max(1, l.qtd || l.quantidade || 1);

  function trainingRows() {
    const rows = [];
    // before the first study, bootstrap from the runed listings already seen in item details
    const seed = latest ? latest.listings : Object.values(getDetails ? getDetails() : {}).flatMap((d) => (d.anuncios || []).filter((a) => a.especial && !a.minha).map((a) => ({ ...a, itemId: d.itemId })));
    for (const l of seed) { const s = slotFor(l.itemId); if (s) rows.push({ itemId: l.itemId, slot: s, unit: unit(l), refino: l.refino, cartas: l.cartas, opcoes: l.opcoes, weight: 1 }); }
    const since = Date.now() - 30 * DAY;
    for (const g of gone) {
      if (g.to < since || !(g.pSale > 0.3)) continue;
      const s = slotFor(g.itemId); if (!s) continue;
      rows.push({ itemId: g.itemId, slot: s, unit: unit(g), refino: g.refino, cartas: g.cartas, opcoes: g.opcoes, weight: g.confirmed ? 6 : 3 * g.pSale, sale: true });
    }
    // Watch-mode sales where the exact listing (and so its runes) was identified: real prices, heaviest weight.
    for (const t of getTape ? getTape() : []) {
      if (!t.matched || !t.opcoes) continue;
      const s = slotFor(t.itemId); if (!s) continue;
      rows.push({ itemId: t.itemId, slot: s, unit: t.unit, refino: t.refino || 0, cartas: t.cartas, opcoes: t.opcoes, weight: 8, sale: true });
    }
    for (const l of getListings()) {
      if (l.status !== 'VENDIDA' || !(l.opcoes && l.opcoes.length)) continue;
      const s = slotFor(l.itemId); if (!s) continue;
      rows.push({ itemId: l.itemId, slot: s, unit: unit(l), refino: l.refino, cartas: l.cartas, opcoes: l.opcoes, weight: 6, sale: true });
    }
    // Outlier guard: drop sales far below that item's cheapest ask (gifts, 1-zeny transfers, typos)
    // and anything under 100 zeny. Heavy-weighted sales would otherwise drag the item value down.
    const minAsk = new Map();
    for (const r of rows) if (!r.sale && r.weight === 1) minAsk.set(r.itemId, Math.min(minAsk.get(r.itemId) ?? Infinity, r.unit));
    return rows.filter((r) => r.unit >= 100 && (!r.sale || !minAsk.has(r.itemId) || r.unit >= 0.2 * minAsk.get(r.itemId)));
  }

  /* Calibration from YOUR listing history (survival fit, so unsold listings count too, not just the ones that sold).
     For each of your runed listings: x = log(price / fair), exposure t (days listed until sold, or until now if active),
     sold = 1/0, base rate h0 = item sales per day / active listings. Model: daily hazard h = h0 · e^α · (price/fair)^-k.
     Maximum likelihood (with mild priors α ~ N(0,1), k ~ N(2.5,1)) gives:
       k      = how strongly price slows sales
       level  = e^(α/k): if your items sell faster than predicted at fair, the fair value is too low by that factor. */
  function calibrateLevel() {
    level = { factor: 1, n: 0 };
    const sales = new Map((getEvents ? getEvents() : []).filter((e) => e.tipo === 'VENDA').map((e) => [e.listagemId, e.em]));
    const obs = [];
    const now = Date.now();
    for (const l of getListings()) {
      if (!(l.opcoes || []).length || !l.criadaEm || !['VENDIDA', 'ATIVA'].includes(l.status)) continue;
      const unitP = l.precoMinor / (l.quantidade || 1);
      if (!(unitP >= 100)) continue;
      const end = l.status === 'VENDIDA' ? sales.get(l.id) : now;
      if (!end || end <= l.criadaEm) continue;
      const f = fair({ ...l, qtd: l.quantidade, withSubs: true, rarity: false });
      const hz = baseHazard(l.itemId);
      if (!f || !hz) continue;
      const x = Math.log(unitP / f.value);
      if (Math.abs(x) > 4) continue;                       // gifts / typos
      obs.push({ x, t: Math.max(0.01, (end - l.criadaEm) / 864e5), d: l.status === 'VENDIDA' ? 1 : 0, h0: hz.h0 });
    }
    const n = obs.length, sold = obs.filter((o) => o.d).length;
    if (n < 10 || sold < 5) { level = { factor: 1, n, sold }; return; }
    let a = 0, k = 2.5;
    for (let it = 0; it < 50; it++) {
      let ga = -a / 1, gk = -(k - 2.5) / 1, haa = -1, hak = 0, hkk = -1;    // priors
      for (const o of obs) {
        const h = o.h0 * Math.exp(a - k * o.x), th = o.t * h;
        ga += o.d - th; gk += -o.d * o.x + th * o.x;
        haa -= th; hak += th * o.x; hkk -= th * o.x * o.x;
      }
      const det = haa * hkk - hak * hak || -1e-9;
      const da = -(hkk * ga - hak * gk) / det, dk = -(-hak * ga + haa * gk) / det;
      a += Math.max(-1, Math.min(1, da)); k = Math.max(0.5, Math.min(6, k + Math.max(-1, Math.min(1, dk))));
      if (Math.abs(da) + Math.abs(dk) < 1e-6) break;
    }
    // The fit separates "how fast" from "price sensitivity" only with enough data. Use its k only when it lands well
    // inside the bounds. Price level comes from the sold listings themselves (sold ÷ fair), shrunk toward 1 while few.
    const kOk = sold >= 15 && k > 0.8 && k < 5;
    const logs = obs.filter((o) => o.d).map((o) => o.x);
    const meanLog = logs.reduce((s2, v) => s2 + v, 0) / logs.length;
    // capped at 1.2 (2026-12-01 backtest on 897 real sales: with the uncapped x1.59 the median sale was 0.59x fair;
    // the factor is fitted on ~35 of our own sales only, which over-represents what sold)
    const factor = Math.min(1.2, Math.max(0.67, Math.exp((meanLog * logs.length) / (logs.length + 10))));
    level = { factor, rawRatio: Math.exp(meanLog), alpha: a, k: kOk ? k : null, kFit: k, n, sold };
  }

  function refit() {
    models = fitModels(trainingRows());
    level = { factor: 1, n: 0 };
    try { calibrateLevel(); } catch (e) { level = { factor: 1, n: 0 }; }   // first call at startup runs before the indexes exist
    // calibration: how the chance of a listing vanishing (sold) in one study interval moves with price / fair value
    const S = calibSamples.filter((s) => isFinite(s.x));
    if (S.length >= 200) {
      const { a, b } = logistic(S.map((s) => s.x), S.map((s) => s.y));
      const days = S.reduce((t, s) => t + s.days, 0) / S.length;
      calib = { a, b, n: S.length, days, k: Math.min(8, Math.max(0.5, -b)) };
    } else calib = { n: S.length, k: 2.5, assumed: true };
  }
  refit();

  // 90th-percentile ask per item: a fair value above what nearly every seller asks is extrapolation, so cap it there.
  let askCap = new Map();
  function buildCaps() {
    askCap = new Map();
    const by = new Map();
    for (const l of latest?.listings || []) { if (!by.has(l.itemId)) by.set(l.itemId, []); by.get(l.itemId).push(unit(l)); }
    for (const [id, arr] of by) if (arr.length >= 5) { arr.sort((a, b) => a - b); askCap.set(id, arr[arr.length - 1]); }
  }
  buildCaps();

  // Substitutes index: slot -> [{listing, runes map}] (any item of that slot), for "what else could a buyer take".
  const runeMap = (opcoes) => { const m = {}; for (const o of opcoes || []) { const t = optType(o); if (t) m[t] = Math.max(m[t] || 0, optVal(o)); } return m; };
  let subIdx = new Map();
  // rune demand per slot: 1 − share of that rune's stock sitting unsold for 3+ days in the latest study
  let runeDemand = new Map();   // slot -> Map(stat -> {demand, n})
  function buildDemand() {
    runeDemand = new Map();
    const at = latest?.at || Date.now();
    for (const l of latest?.listings || []) {
      const sl = slotFor(l.itemId); if (!sl) continue;
      if (!runeDemand.has(sl)) runeDemand.set(sl, new Map());
      const old = at - (l.criadaEm || at) > 3 * 864e5;
      for (const t of new Set((l.opcoes || []).map(optType).filter(Boolean))) { const m = runeDemand.get(sl); const g = m.get(t) || { n: 0, stale: 0 }; g.n++; if (old) g.stale++; m.set(t, g); }
    }
  }
  const demandOf = (slot, opcoes) => {
    const m = runeDemand.get(slot); if (!m) return null;
    const vals = [...new Set((opcoes || []).map(optType).filter(Boolean))].map((t) => m.get(t)).filter((g) => g && g.n >= 5).map((g) => 1 - g.stale / g.n);
    return vals.length ? Math.max(...vals) : null;
  };
  function buildSubs() {
    buildDemand();
    subIdx = new Map();
    for (const l of latest?.listings || []) {
      const s = slotFor(l.itemId); if (!s) continue;
      if (!subIdx.has(s)) subIdx.set(s, []);
      subIdx.get(s).push({ l, r: runeMap(l.opcoes), u: unit(l) });
    }
    oppCache = null; tapeByItem = null; compIdx = null; rollIdx = null;
  }
  let oppCache = null, tapeByItem = null, compIdx = null, rollIdx = null;
  /* Comparable evidence per item: real sales (watch tape, vanished listings likely sold, your own sales; last 30 days)
     and current asks from item details. The per-slot model compresses high rune rolls (log1p, pooled across items),
     so for a top roll on a cheap base it can sit at a fraction of what that exact item and rune actually sell for. */
  function buildComps() {
    compIdx = new Map();
    const get = (id) => { id = Number(id); let e = compIdx.get(id); if (!e) compIdx.set(id, (e = { sales: [], asks: [] })); return e; };
    const since = Date.now() - 30 * DAY, seen = new Set();
    for (const t of getTape ? getTape() : []) {
      if (!t.matched || !(t.opcoes || []).length || t.at < since) continue;
      if (t.listingId) { if (seen.has(t.listingId)) continue; seen.add(t.listingId); }
      get(t.itemId).sales.push({ unit: t.unit, ok: optKey(t.opcoes), r: runeMap(t.opcoes), refino: t.refino || 0, opcoes: t.opcoes, at: t.at, src: 'vigia' });
    }
    for (const g of gone) {
      if (g.to < since || !(g.pSale > 0.5) || seen.has(g.id) || !(g.opcoes || []).length) continue;
      seen.add(g.id); get(g.itemId).sales.push({ unit: unit(g), ok: optKey(g.opcoes), r: runeMap(g.opcoes), refino: g.refino || 0, opcoes: g.opcoes, at: g.to, src: g.confirmed ? 'sumiu (confirmado)' : 'sumiu (provável)' });
    }
    for (const l of getListings()) {
      if (l.status !== 'VENDIDA' || !(l.opcoes || []).length || seen.has(l.id) || (l.criadaEm || 0) < since) continue;
      seen.add(l.id); get(l.itemId).sales.push({ unit: unit(l), ok: optKey(l.opcoes), r: runeMap(l.opcoes), refino: l.refino || 0, opcoes: l.opcoes, at: l.vendidaEm || l.atualizadaEm || l.criadaEm, src: 'você' });
    }
    for (const d of Object.values(getDetails ? getDetails() : {})) for (const a of d.anuncios || []) {
      if (a.minha || a.status !== 'ATIVA' || !(a.opcoes || []).length) continue;
      get(d.itemId).asks.push({ unit: unit(a), ok: optKey(a.opcoes), r: runeMap(a.opcoes), refino: a.refino || 0, opcoes: a.opcoes, at: a.criadaEm, id: a.id, src: 'anúncio' });
    }
  }
  /* Rarity of rune rolls, per slot and stat: every roll in the latest study (asks) plus 30 days of seen sales, with
     prices. A roll in the slot's top 1% that almost nobody has is a different market from ordinary copies (hats: ATQ
     is +2 typically, +10 is the top 1%, the few +12..+18 ask 20-45M), and the model + "3x normal sales" cap miss it. */
  function buildRolls() {
    rollIdx = new Map();
    const add = (itemId, opcoes, u, sale) => {
      const slot = slotFor(itemId); if (!slot) return;
      for (const [t, v] of Object.entries(runeMap(opcoes))) { const k = slot + '|' + t; let a = rollIdx.get(k); if (!a) rollIdx.set(k, (a = [])); a.push({ v, u, sale }); }
    };
    for (const l of latest?.listings || []) add(l.itemId, l.opcoes, unit(l), false);
    const since = Date.now() - 30 * DAY, seen = new Set();
    for (const t of getTape ? getTape() : []) {
      if (!(t.opcoes || []).length || t.at < since) continue;
      if (t.listingId) { if (seen.has(t.listingId)) continue; seen.add(t.listingId); }
      add(t.itemId, t.opcoes, t.unit, true);
    }
    for (const a of rollIdx.values()) a.sort((x, y) => x.v - y.v);
  }
  const RARE = { 'único': 2.5, 'raríssimo': 1.8, 'raro': 1.35 };
  function rarity(slot, opcoes) {
    if (!rollIdx) buildRolls();
    const out = [];
    for (const [t, v] of Object.entries(runeMap(opcoes))) {
      const a = rollIdx.get(slot + '|' + t); if (!a || a.length < 40) continue;
      const p99 = a[Math.floor(0.99 * (a.length - 1))].v, med = a[a.length >> 1].v;
      if (v < p99 || v < 2 * med || v < med + 3) continue;                  // only the real outliers
      const ge = a.filter((x) => x.v >= v), top = a.filter((x) => x.v >= p99);
      const tier = ge.length === 0 ? 'único' : ge.length <= 2 ? 'raríssimo' : ge.length <= 5 ? 'raro' : null;
      if (!tier) continue;
      const sold = top.filter((x) => x.sale).map((x) => x.u).sort((p, q) => p - q);
      out.push({ stat: t, value: v, tier, mult: RARE[tier], seen: a.length, atLeast: ge.length, typical: med, top1: p99, max: a[a.length - 1].v,
        topSales: sold.length, topSaleMed: sold.length ? Math.round(sold[sold.length >> 1]) : null,
        examples: [...top].sort((p, q) => q.v - p.v || q.u - p.u).slice(0, 5).map((x) => ({ v: x.v, u: Math.round(x.u), sale: x.sale })) });
    }
    return out;
  }
  /* Same item, same rune types (no extras), each rune at least as strong, refine at least as high. */
  function comps(x) {
    if (!compIdx) buildComps();
    const e = compIdx.get(Number(x.itemId)); if (!e) return { sales: [], asks: [] };
    const k = optKey(x.opcoes), mine = runeMap(x.opcoes), keys = Object.keys(mine);
    const ok = (c) => c.ok === k && c.refino >= (x.refino || 0) && keys.every((t) => (c.r[t] || 0) >= mine[t]);
    return { sales: e.sales.filter(ok).map((c) => c.unit).sort((a, b) => a - b), asks: e.asks.filter(ok).map((c) => c.unit).sort((a, b) => a - b) };
  }
  buildSubs();
  /* Market price of the plain item: min(cheapest ask, 7-day average sale), once it has 3+ sales in 7 days.
     The rune model fits each item's base from its runed listings only, shrunk toward the slot average, so an expensive
     item with few runed copies came out far too cheap (2026-12-05: Bola de Ferro Ensanguentada sells at ~15-19M plain;
     the model put it at ~11M and adding Velocidade de ataque +2% dropped the estimate to 3.3M via a cheap Luva). */
  const plainRef = (itemId) => { const m = meta(itemId); return m && (m.vendas7Dias || 0) >= 3 && m.menorUnitarioMinor > 0 && m.media7DiasMinor > 0 ? Math.min(m.menorUnitarioMinor, m.media7DiasMinor) : null; };
  // model base, raised to the plain market price when the market says the item is worth more (same units as the model, before the level factor)
  const baseOf = (slot, itemId) => { const m = models[slot]; if (!m) return null; const b = Math.exp(m.mean + (m.itemEff[itemId] ?? 0)), p = plainRef(itemId); return p && p / (level.factor || 1) > b ? p / (level.factor || 1) : b; };
  queueMicrotask(() => { try { calibrateLevel(); } catch (e) { console.error('calibração:', e.message); } });

  /* Cheapest listings of ANY item in the same slot that a buyer could take instead of mine:
     every rune of mine present at equal or higher value (extra runes allowed), refine >= mine, and a comparable
     base item (model base value within ±50%). adj = their price × (my base / their base). */
  function substitutes(x, limit = 6) {
    const slot = x.slot || slotFor(x.itemId);
    const list = subIdx.get(slot);
    if (!list) return [];
    const mine = runeMap(x.opcoes), keys = Object.keys(mine);
    const myBase = baseOf(slot, x.itemId);
    const items = getItems();
    const out = [];
    for (const { l, r, u } of list) {
      if (l.id === x.id || (l.refino || 0) < (x.refino || 0)) continue;
      let ok = true; for (const k of keys) if (!((r[k] || 0) >= mine[k])) { ok = false; break; }
      if (!ok) continue;
      const same = l.itemId === Number(x.itemId);
      const theirBase = baseOf(slot, l.itemId);
      const ratio = same ? 1 : myBase && theirBase ? myBase / theirBase : null;
      if (ratio == null || ratio < 1 / 1.5 || ratio > 1.5) continue;
      // A listing far below its own item's real sales (< 25% of the 7-day average sale) is usually one nobody wants
      // (it sits there for a reason). Keep it visible but don't let it set prices.
      const tm = items[l.itemId + '|ZENY'];
      const outlier = !!(tm && (tm.vendas7Dias || 0) >= 3 && tm.media7DiasMinor && u < 0.25 * tm.media7DiasMinor);
      out.push({ id: l.id, itemId: l.itemId, nome: tm?.nome, icone: tm?.icone, unit: u, adj: u * ratio, ratio, sameItem: same, refino: l.refino, opcoes: l.opcoes, outlier });
    }
    return out.sort((a, b) => a.adj - b.adj).slice(0, limit);
  }

  /* Highest real-sale evidence for an item: 7-day average sale, last sale, detected sales (90th pct). */
  function realizedRef(itemId) {
    const m = meta(itemId); if (!m) return null;
    const ev = [];
    if ((m.vendas7Dias || 0) >= 3 && m.media7DiasMinor) ev.push(m.media7DiasMinor);
    if (m.ultimaVenda?.unitarioMinor && (m.vendas7Dias || 0) >= 3) ev.push(m.ultimaVenda.unitarioMinor);
    // tape prices by item, built once per refresh (rebuilding the whole tape on every fair() call froze the server for 15 s)
    if (!tapeByItem) { tapeByItem = new Map(); for (const x of getTape ? getTape() : []) { const a = tapeByItem.get(x.itemId) || []; a.push(x.unit); tapeByItem.set(x.itemId, a); } for (const a of tapeByItem.values()) a.sort((p, q) => p - q); }
    const t = tapeByItem.get(Number(itemId)) || [];
    if (t.length >= 3) ev.push(t[Math.floor((t.length - 1) * 0.9)]);
    return ev.length ? Math.max(...ev) : null;
  }

  function fair(x) {
    const slot = x.slot || slotFor(x.itemId);
    if (!slot) return null;
    const f = fairValue(models, { ...x, slot });
    if (!f) return f;
    if (level.factor !== 1) { f.value *= level.factor; f.low *= level.factor; f.high *= level.factor; f.levelFactor = level.factor; }
    // anchor the item's base to its plain market price (see plainRef). The slot model's rune premiums are multipliers
    // learned mostly on cheap items (Velocidade de ataque +2% = x3.7 on a ~1.3M accessory); on a 15M item that would read
    // 55M. So when the market base is higher, the runes add the zeny they add on the model base, on top of the plain price.
    const plain = plainRef(x.itemId), effBase = f.base * (level.factor || 1);
    if (plain && plain > effBase) {
      const prem = f.value - effBase, v = plain + prem;
      f.low = Math.max(plain * 0.85, plain + (f.low - effBase)); f.high = plain + Math.max(prem, f.high - effBase); f.value = v;
      f.anchored = { plain: Math.round(plain), modelBase: Math.round(effBase), premium: Math.round(prem) };
    }
    const upOnly = !(f.parts || []).some((q) => q.pct < 0);   // no rune/refine part that lowers the price
    const cap = askCap.get(Number(x.itemId));
    if (cap && f.value > cap) { const r = cap / f.value; f.modelValue = f.modelValue || f.value; f.value = cap; f.low *= r; f.high *= r; f.capped = true; }
    f.weakSlot = (models[slot]?.n || 0) < 300;
    const real = realizedRef(x.itemId);
    if (real && f.value > 3 * real) { const r = (3 * real) / f.value; f.modelValue = f.modelValue || f.value; f.value *= r; f.low *= r; f.high *= r; f.bySales = real; }
    if (x.withSubs !== false && x.opcoes && x.opcoes.length) {
      const subs = substitutes({ ...x, slot });
      const other = subs.find((s) => !s.sameItem && !s.outlier);
      f.subs = subs;
      // A buyer can take an equivalent item from the same slot instead, so fair can't exceed that (base-adjusted)
      // price. One cheap listing is weak evidence, so a substitute never pulls fair below half of the estimate before it.
      if (other && other.adj < f.value) {
        const floor = 0.5 * f.value;
        f.modelValue = f.modelValue || f.value; f.value = Math.max(other.adj, floor); f.low = Math.min(f.low, f.value); f.bySubstitute = other; f.subFloored = other.adj < floor;
      }
    }
    // a copy with only price-raising runes is never worth less than the plain item sells for
    if (plain && upOnly && f.value < plain) { const r = plain / f.value; f.value = plain; f.low = Math.max(f.low, plain * 0.85); f.high *= r; f.plainFloor = true; }
    if (f.weakSlot && f.confidence === 'alta') f.confidence = 'média';
    // Comparable evidence wins over the model when it says the item is worth MORE (lowering is the substitutes' job).
    // Value = 40th percentile of comparable sales, never above the cheapest comparable ask (a buyer takes that first).
    // Confidence now describes the evidence for THESE runes, not how many listings the base item has.
    if (x.opcoes && x.opcoes.length) {
      const c = comps(x);
      f.evidence = { sales: c.sales.length, asks: c.asks.length, minAsk: c.asks[0] ?? null };
      let cf = null;
      if (c.sales.length >= 2) cf = c.sales[Math.floor((c.sales.length - 1) * 0.25)];
      else if (c.sales.length === 1 && c.asks.length) cf = Math.min(c.sales[0], c.asks[0]);
      if (cf != null && c.asks.length) cf = Math.min(cf, c.asks[0]);
      // another item with equal-or-better runes listed cheaper still caps it: a buyer can take that one
      // another item with equal-or-better runes listed cheaper still caps it (a buyer can take that one), unless 2+ sales
      // of THIS item with these runes say otherwise: the base adjustment between two items is only an estimate
      const sub = (f.subs || []).find((s) => !s.sameItem && !s.outlier);
      if (cf != null && sub && sub.adj < cf && c.sales.length < 2) cf = sub.adj;
      if (cf != null && cf > f.value) { const r = cf / f.value; f.modelValue = f.modelValue || f.value; f.value = cf; f.low *= r; f.high *= r; f.byComps = { sales: c.sales.length, ref: cf }; if (!(sub && sub.adj <= cf)) delete f.bySubstitute; }
      f.confidence = c.sales.length >= 3 ? 'alta' : c.sales.length || c.asks.length ? 'média' : f.confidence === 'baixa' ? 'baixa' : 'média';
      if (!c.sales.length && !c.asks.length) f.modelOnly = true;
      // rarity premium (sell side only: buying decisions pass rarity:false). Only when nobody sold this item with
      // these runes or better: then the value is the uncapped model times the rarity multiplier, never above a
      // cheaper copy someone already asks for (same item, equal-or-better runes) or an equivalent substitute, and
      // at least ~70% of what top-1% rolls of this slot actually sold for.
      if (x.rarity !== false) {
        const rr = rarity(slot, x.opcoes);
        if (rr.length) {
          const mult = Math.min(4, rr.reduce((m, r) => m * r.mult, 1));
          f.rarity = { runes: rr, mult, applied: false };
          if (!c.sales.length) {
            let uv = (f.modelValue || f.value) * mult;
            const topRef = Math.max(0, ...rr.filter((r) => r.topSales >= 2).map((r) => r.topSaleMed));
            if (topRef) uv = Math.max(uv, 0.7 * topRef);
            if (c.asks.length) uv = Math.min(uv, c.asks[0]);
            if (sub && !rr.some((r) => r.tier === 'único')) uv = Math.min(uv, Math.max(sub.adj, f.value));
            if (uv > f.value * 1.05) {
              const r = uv / f.value;
              Object.assign(f.rarity, { applied: true, from: Math.round(f.value), topRef: topRef || null });
              f.modelValue = f.modelValue || f.value; f.value = uv; f.low *= r; f.high *= r;
              f.confidence = 'baixa';                    // a guess by construction: no sale to anchor it
            }
          }
        }
      }
    }
    return f;
  }

  /* Expected daily chance that one listing of this item sells when priced at its fair value. */
  function baseHazard(itemId) {
    const m = meta(itemId);
    if (!m) return null;
    const perDay = (m.vendas7Dias || 0) / 7;
    return { perDay, listings: m.anuncios || 0, h0: Math.max(0.002, perDay / Math.max(1, m.anuncios || 1)) };
  }

  function finalize(at) {
    if (!pending || !pending.listings.length) { pending = null; return { ok: false }; }
    const prevMeta = studies.at(-1);
    const id = (prevMeta?.id || 0) + 1;
    const study = { id, at: pending.at || at, items: pending.items, listings: pending.listings };
    fs.writeFileSync(path.join(DIR, id + '.json'), JSON.stringify(study));
    let goneNow = [], salesNow = 0;
    const prev = latest;
    if (prev) {
      const ids = new Set(study.listings.map((l) => l.id));
      const studied = new Set(Object.keys(study.items).map(Number));
      const byItem = new Map();
      for (const l of prev.listings) {
        if (!studied.has(l.itemId)) continue;           // item not re-read this time: unknown, skip
        if (!byItem.has(l.itemId)) byItem.set(l.itemId, { gone: [], stayed: [] });
        byItem.get(l.itemId)[ids.has(l.id) ? 'stayed' : 'gone'].push(l);
      }
      const days = Math.max(0.05, (study.at - prev.at) / DAY);
      for (const [itemId, g] of byItem) {
        const t1 = study.items[itemId]?.resumo?.totalDeNegociacoes, t0 = prev.items[itemId]?.resumo?.totalDeNegociacoes;
        const sales = t1 != null && t0 != null ? Math.max(0, t1 - t0) : null;
        salesNow += sales || 0;
        const pSale = g.gone.length ? (sales == null ? 0.5 : Math.min(1, sales / g.gone.length)) : 0;
        const last = meta(itemId)?.ultimaVenda;
        for (const l of g.gone) {
          const confirmed = !!(last && last.em > prev.at && last.em <= study.at && Math.abs(last.unitarioMinor - unit(l)) <= Math.max(1, unit(l) * 0.002));
          goneNow.push({ ...l, itemId, from: prev.at, to: study.at, pSale: confirmed ? 1 : pSale, confirmed });
        }
        // calibration samples use the model as it was before this study
        for (const [list, gotGone] of [[g.gone, 1], [g.stayed, 0]]) for (const l of list) {
          const f = fair({ itemId, refino: l.refino, cartas: l.cartas, opcoes: l.opcoes, withSubs: false, rarity: false });
          if (!f) continue;
          calibSamples.push({ x: Math.log(unit(l) / f.value), y: gotGone ? pSale : 0, days });
        }
      }
      gone = gone.concat(goneNow).filter((x) => x.to > Date.now() - 90 * DAY);
      calibSamples = calibSamples.slice(-30000);
      save('gone', gone); save('calib', calibSamples);
    }
    studies.push({ id, at: study.at, items: Object.keys(study.items).length, listings: study.listings.length, gone: goneNow.length, sales: salesNow });
    save('studies', studies);
    latest = study;
    pending = null;
    refit();
    buildCaps();
    buildSubs();
    return { ok: true, id, listings: study.listings.length, gone: goneNow.length };
  }

  return {
    ingest(p) {
      if (p.kind === 'runes-start') { pending = { at: p.at, items: {}, listings: [] }; return { ok: true }; }
      if (p.kind === 'runes-chunk') {
        if (!pending) pending = { at: Date.now(), items: {}, listings: [] };
        for (const it of p.items || []) {
          pending.items[it.itemId] = { resumo: it.resumo, variacoes: it.variacoes };
          for (const e of it.especiais || []) pending.listings.push({ ...e, itemId: it.itemId });
        }
        return { ok: true, listings: pending.listings.length };
      }
      if (p.kind === 'runes-done') return finalize(p.at || Date.now());
      return null;
    },
    due(hours) { const l = studies.at(-1); return !l || Date.now() - l.at > hours * 36e5; },
    fair,
    substitutes,

    /* Everything about one equipment slot: its items, how they sell, and what each rune costs right now. */
    slotReport(slot) {
      const items = getItems();
      const m = models[slot];
      const rows = Object.values(items).filter((r) => r.moeda === 'ZENY' && ['armas', 'armaduras', 'acessorios'].includes(r.categoria) && slotOf(r.tipo, r.categoria) === slot);
      const tape = (getTape ? getTape() : []).filter((t) => slotOf(t.tipo, t.categoria) === slot);
      const tapeBy = new Map();
      for (const t of tape) { if (!tapeBy.has(t.itemId)) tapeBy.set(t.itemId, []); tapeBy.get(t.itemId).push(t); }
      const itemsOut = rows.map((r) => {
        const v = r.vendas7Dias || 0, a = r.anuncios || 0;
        return { itemId: r.itemId, nome: r.nome, icone: r.icone, tipo: r.tipo, anuncios: a, vendas7d: v, avg7: r.media7DiasMinor ?? null, min: r.menorUnitarioMinor ?? null,
          last: r.ultimaVenda || null, sellThrough: v + a ? v / (v + a) : 0, daysOfStock: v ? a / (v / 7) : null,
          base: m ? Math.exp(m.mean + (m.itemEff[r.itemId] ?? 0)) : null, detected: (tapeBy.get(r.itemId) || []).length };
      }).sort((x, y) => y.vendas7d - x.vendas7d || y.anuncios - x.anuncios);
      const listings = (latest?.listings || []).filter((l) => slotFor(l.itemId) === slot);
      // ---- rune demand and value evidence (asks from the latest study + real sales) ----
      const studyAt = latest?.at || Date.now();
      const STALE = 3 * 864e5;
      const baseRel = (l) => { const b = baseOf(slot, l.itemId); return b ? unit(l) / b : null; };
      const typesOf = (l) => [...new Set((l.opcoes || []).map(optType).filter(Boolean))];
      // real sales with known runes in this slot: watch-mode (identified), vanished between studies (likely sold), your own
      const soldRows = [];
      for (const t of tape) if (t.matched && t.opcoes) soldRows.push({ itemId: t.itemId, opcoes: t.opcoes, unit: t.unit, w: 1 });
      for (const g of gone) if (g.pSale >= 0.5 && slotFor(g.itemId) === slot) soldRows.push({ itemId: g.itemId, opcoes: g.opcoes, unit: unit(g), w: g.confirmed ? 1 : g.pSale });
      for (const l of getListings()) if (l.status === 'VENDIDA' && (l.opcoes || []).length && slotFor(l.itemId) === slot) soldRows.push({ itemId: l.itemId, opcoes: l.opcoes, unit: unit(l), w: 1 });
      const med = (arr) => { if (!arr.length) return null; const z = [...arr].sort((x, y) => x - y); return z[z.length >> 1]; };
      // how many runes: more runes, more value?
      const byCount = new Map();
      for (const l of listings) { const n = Math.min(4, typesOf(l).length); if (!byCount.has(n)) byCount.set(n, { n, asks: 0, rel: [], stale: 0, sold: 0, soldRel: [] }); const g = byCount.get(n); g.asks++; const r = baseRel(l); if (r) g.rel.push(r); if (studyAt - (l.criadaEm || studyAt) > STALE) g.stale++; }
      for (const x of soldRows) { const n = Math.min(4, typesOf(x).length); if (!byCount.has(n)) byCount.set(n, { n, asks: 0, rel: [], stale: 0, sold: 0, soldRel: [] }); const g = byCount.get(n); g.sold += x.w; const r = baseRel(x); if (r) g.soldRel.push(r); }
      const runeCount = [...byCount.values()].sort((x, y) => x.n - y.n).map((g) => ({ n: g.n, asks: g.asks, medRel: med(g.rel), staleShare: g.asks ? g.stale / g.asks : null, sold: Math.round(g.sold * 10) / 10, soldMedRel: med(g.soldRel), sellThrough: g.sold + g.asks ? g.sold / (g.sold + g.asks) : null }));
      const stats = (m?.stats || []).map((st) => {
        const withIt = listings.filter((l) => typesOf(l).includes(st.stat));
        const single = withIt.filter((l) => typesOf(l).length === 1);
        const soldWith = soldRows.filter((x) => typesOf(x).includes(st.stat));
        const soldW = soldWith.reduce((t, x) => t + x.w, 0);
        const stale = withIt.filter((l) => studyAt - (l.criadaEm || studyAt) > STALE).length;
        const demand = { soldN: Math.round(soldW * 10) / 10, sellThrough: soldW + withIt.length ? soldW / (soldW + withIt.length) : null, staleShare: withIt.length ? stale / withIt.length : null,
          singleN: single.length, singleMedRel: med(single.map(baseRel).filter(Boolean)), soldMedRel: med(soldWith.map(baseRel).filter(Boolean)) };
        const cheapestAt = (thr) => {
          let best = null;
          for (const l of listings) {
            const v = Math.max(0, ...(l.opcoes || []).filter((o) => optType(o) === st.stat).map(optVal));
            if (v >= thr && (!best || unit(l) < best.unit)) best = { unit: unit(l), itemId: l.itemId, nome: items[l.itemId + '|ZENY']?.nome, runes: (l.opcoes || []).map((o) => o.texto).join(', ') };
          }
          return best;
        };
        const sold = tape.filter((t) => t.matched && (t.opcoes || []).some((o) => optType(o) === st.stat)).map((t) => t.unit).sort((x, y) => x - y);
        // score: value of the rune at a typical roll × how well it sells (real sales when there are enough, otherwise
        // the share of its stock that is NOT sitting unsold for 3+ days)
        const demandScore = demand.soldN >= 5 ? Math.min(1, (demand.sellThrough || 0) * 2) : 1 - (demand.staleShare ?? 1);
        return { ...st, ...demand, offers: withIt.length, demandScore, score: Math.max(0, st.premMed) * demandScore,
          cheapTypical: cheapestAt(st.medVal), cheapHigh: cheapestAt(st.p90Val), soldMedian: sold.length ? sold[sold.length >> 1] : null, tapeSold: sold.length };
      }).sort((x, y) => y.score - x.score);
      return { slot, model: m ? { n: m.n, items: m.items, r2: m.r2, sd: m.sd, refPct: Math.exp(m.refBeta || 0) - 1, cardPct: Math.exp(m.cardBeta || 0) - 1, medianUnit: m.medianUnit } : null,
        items: itemsOut, stats, runeCount, studyAt, salesKnown: soldRows.length, sales: tape.sort((x, y) => y.at - x.at).slice(0, 100), slots: Object.keys(models).sort() };
    },
    /* Runes that roll on this item's slot (for the price estimator): how they are written in game, how common,
       typical / top rolls and what one point is worth in the slot's model. */
    runeOptions(itemId) {
      const slot = slotFor(itemId), m = models[slot] || null;
      const ex = new Map(), cnt = new Map(), vals = new Map();
      for (const l of latest?.listings || []) {
        if (slotFor(l.itemId) !== slot) continue;
        for (const o of l.opcoes || []) {
          const t = optType(o); if (!t) continue;
          cnt.set(t, (cnt.get(t) || 0) + 1); if (!ex.has(t)) ex.set(t, String(o.texto || o).replace(' variável', ''));
          const a = vals.get(t) || []; a.push(optVal(o)); vals.set(t, a);
        }
      }
      const st = new Map((m?.stats || []).map((s) => [s.stat, s]));
      const stats = [...cnt.keys()].map((t) => {
        const s = st.get(t) || {}, sample = ex.get(t), v = (vals.get(t) || []).sort((a, b) => a - b);
        return { stat: t, label: sample.replace(/\s*[+\-−]?\s*\d+([.,]\d+)?\s*%?\s*$/, '').trim(), pct: /%\s*$/.test(sample), neg: /[-−]\s*\d+([.,]\d+)?\s*%?\s*$/.test(sample),
          n: cnt.get(t), min: v[0] ?? null, med: v.length ? v[v.length >> 1] : null, max: v.length ? v[v.length - 1] : null, perPointPct: s.perPointPct ?? null };
      }).sort((a, b) => b.n - a.n);
      return { slot, stats };
    },
    compsRaw(itemId) { if (!compIdx) buildComps(); const e = compIdx.get(Number(itemId)) || { sales: [], asks: [] }; const o = (c) => ({ unit: c.unit, refino: c.refino, opcoes: c.opcoes, at: c.at, src: c.src, id: c.id }); return { sales: e.sales.map(o), asks: e.asks.map(o) }; },
    refresh() { refit(); oppCache = null; tapeByItem = null; compIdx = null; rollIdx = null; },
    baseHazard,
    sim() {
      if (calib?.assumed && level.k) return { ...calib, k: level.k, assumed: false, source: 'suas vendas', n: level.n, level };
      return { ...calib, level };
    },
    lastStudy() { return studies.at(-1) || null; },

    summary() {
      const items = getItems();
      const out = {};
      for (const [slot, m] of Object.entries(models)) {
        const top = Object.entries(m.itemEff).map(([id, e]) => ({ itemId: Number(id), nome: items[id + '|ZENY']?.nome, icone: items[id + '|ZENY']?.icone, base: Math.exp(m.mean + e), n: m.itemN[id] }))
          .sort((a, b) => b.base - a.base);
        out[slot] = { slot, n: m.n, items: m.items, sd: m.sd, r2: m.r2, medianUnit: m.medianUnit, refPct: Math.exp(m.refBeta || 0) - 1, cardPct: Math.exp(m.cardBeta || 0) - 1, stats: m.stats, topItems: top.slice(0, 12) };
      }
      return { studies, models: out, calib, gone: gone.length, confirmed: gone.filter((g) => g.confirmed).length };
    },

    /* Runed listings asking well under their fair value: resale candidates after the 5% fee. */
    opportunities(limit = 200) {
      if (!latest) return [];
      if (oppCache) return oppCache.slice(0, limit);
      const items = getItems();
      const out = [];
      for (const l of latest.listings) {
        const m0 = items[l.itemId + '|ZENY'] || {};
        if ((m0.vendas7Dias || 0) < 2) continue;            // only items that actually sell
        const f = fair({ id: l.id, itemId: l.itemId, refino: l.refino, cartas: l.cartas, opcoes: l.opcoes, rarity: false });
        if (!f || f.confidence === 'baixa') continue;
        const u = unit(l), profit = f.value * FEE - u;
        if (profit < Math.max(5000, 0.25 * u)) continue;
        const m = items[l.itemId + '|ZENY'] || {};
        const h = baseHazard(l.itemId);
        out.push({ ...l, unit: u, fair: f.value, low: f.low, profit, roi: profit / u, parts: f.parts, confidence: f.confidence, slot: f.slot, nome: m.nome, icone: m.icone, vendas7d: m.vendas7Dias, h0: h?.h0,
          sellThrough: (m.vendas7Dias || 0) / ((m.vendas7Dias || 0) + (m.anuncios || 0)), runeDemand: demandOf(f.slot, l.opcoes), bySubstitute: f.bySubstitute ? { nome: f.bySubstitute.nome, unit: f.bySubstitute.unit } : null, bySales: f.bySales || null });
      }
      oppCache = out.sort((a, b) => b.profit * b.sellThrough - a.profit * a.sellThrough);
      return oppCache.slice(0, limit);
    },

    /* Comparable runed listings for one of my items, from the latest study. */
    /* Latest study grouped by item, to seed the watch mode's "before" picture in the game tab. */
    latestByItem() {
      const out = {};
      for (const l of latest?.listings || []) (out[l.itemId] ||= []).push(l);
      return { at: latest?.at || null, items: out };
    },
    latestListings(itemId) { return latest ? latest.listings.filter((l) => l.itemId === itemId) : []; },
    demand(slot, opcoes) { return slot ? demandOf(slot, opcoes) : null; },
  };
}
