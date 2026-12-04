// Price-per-stat model for runed equipment, per slot.
//
// For every slot (Cabeça, Armadura, Adaga, ...) we fit
//     log(unit price) = slot mean + item effect + Σ β_stat · value + β_ref · refine + β_card · hasCard
// on the asking prices of all runed listings. The item effect absorbs the base value of each item,
// so β_stat is learned from listings of the same item with different runes ("what does +1 ATQ add").
// Asks include many overpriced listings, so the fit is an expectile regression (τ < 0.5): it tracks
// the competitive lower part of the market instead of the average ask. Confirmed sales weigh more.

export const TAU = 0.35;
// Rune values enter as log(1 + value): diminishing returns, so stacking or very high rolls don't explode.
export const feat = (v) => Math.log1p(Math.max(0, v));

const DEACCENT = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '');
export const optType = (o) => String((o && (o.texto || o.nome)) || o || '')
  .replace(/[+\-−]?\s*\d+([.,]\d+)?\s*%?/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
export const optVal = (o) => { const m = String((o && (o.texto || o.nome)) || o || '').match(/(\d+(?:[.,]\d+)?)/); return m ? Number(m[1].replace(',', '.')) : 1; };
const hasCard = (c) => Array.isArray(c) && c.some(Boolean);
export const optKey = (opcoes) => (opcoes || []).map(optType).filter(Boolean).sort().join(' | ');
/* true when `a` has the same rune stat types as `mine`, each at least as strong */
export function atLeastAsGood(a, mine) {
  if (optKey(a) !== optKey(mine)) return false;
  const best = (list) => { const m = {}; for (const o of list || []) { const t = optType(o); m[t] = Math.max(m[t] || 0, optVal(o)); } return m; };
  const x = best(a), y = best(mine);
  return Object.keys(y).every((k) => (x[k] || 0) >= y[k]);
}

/* Slot from the item "tipo" the market returns, e.g. "Equipamento (Cabeça (Meio))" -> "Cabeça (Meio)". */
export function slotOf(tipo, categoria) {
  const t = String(tipo || '').trim();
  const m = t.match(/^Equipamento \((.*)\)$/);
  if (m) return m[1] === 'Cabeça' ? 'Cabeça (Topo)' : m[1];
  if (/^acess/i.test(DEACCENT(t))) return 'Acessório';
  return t || categoria || '?';
}

/* Solve (A) x = b, A symmetric positive definite (dense, small). */
function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c] || 1e-12;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / d; if (!f) continue;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / (r[i] || 1e-12));
}

const quantile = (arr, q) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); const i = (s.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); };

/**
 * rows: [{itemId, slot, unit, refino, cartas, opcoes, weight?}]
 * returns { [slot]: model }
 */
export function fitModels(rows, { tau = TAU, minStat = 6, lambdaItem = 0.5, lambdaStat = 2, iters = 10 } = {}) {
  const bySlot = new Map();
  for (const r of rows) {
    if (!(r.unit > 0)) continue;
    if (!bySlot.has(r.slot)) bySlot.set(r.slot, []);
    bySlot.get(r.slot).push(r);
  }
  const out = {};
  for (const [slot, R] of bySlot) {
    if (R.length < 15) continue;
    // stat vocabulary with enough support
    const cnt = new Map();
    for (const r of R) for (const t of new Set((r.opcoes || []).map(optType).filter(Boolean))) cnt.set(t, (cnt.get(t) || 0) + 1);
    const stats = [...cnt].filter(([, n]) => n >= minStat).map(([t]) => t).sort();
    const items = [...new Set(R.map((r) => r.itemId))];
    const iIdx = new Map(items.map((id, i) => [id, i]));
    const sIdx = new Map(stats.map((s, i) => [s, items.length + i]));
    const P = items.length + stats.length + 3; // + refine, card, other-options count
    const REF = P - 3, CARD = P - 2, OTHER = P - 1;
    const ys = R.map((r) => Math.log(r.unit));
    const mean = ys.reduce((a, b) => a + b, 0) / ys.length;
    const X = R.map((r) => {
      const f = new Map([[iIdx.get(r.itemId), 1]]);
      let other = 0;
      for (const o of r.opcoes || []) {
        const t = optType(o); if (!t) continue;
        if (sIdx.has(t)) f.set(sIdx.get(t), (f.get(sIdx.get(t)) || 0) + feat(optVal(o))); else other++;
      }
      if (r.refino) f.set(REF, r.refino);
      if (hasCard(r.cartas)) f.set(CARD, 1);
      if (other) f.set(OTHER, other);
      return f;
    });
    const lam = Array.from({ length: P }, (_, j) => (j < items.length ? lambdaItem : lambdaStat));
    let beta = new Array(P).fill(0);
    let w = R.map((r) => r.weight || 1);
    for (let it = 0; it < iters; it++) {
      const A = Array.from({ length: P }, () => new Array(P).fill(0)), b = new Array(P).fill(0);
      R.forEach((r, n) => {
        const y = ys[n] - mean, wn = w[n];
        const ent = [...X[n]];
        for (const [j, xj] of ent) { b[j] += wn * xj * y; for (const [k, xk] of ent) A[j][k] += wn * xj * xk; }
      });
      for (let j = 0; j < P; j++) A[j][j] += lam[j];
      beta = solve(A, b);
      // expectile reweighting: points above the fit (overpriced asks) count less
      w = R.map((r, n) => { let p = 0; for (const [j, x] of X[n]) p += beta[j] * x; const res = ys[n] - mean - p; return (r.weight || 1) * (res > 0 ? tau : 1 - tau); });
    }
    const pred = (n) => { let p = mean; for (const [j, x] of X[n]) p += beta[j] * x; return p; };
    const res = R.map((r, n) => ys[n] - pred(n));
    const sd = Math.sqrt(res.reduce((a, e) => a + e * e, 0) / Math.max(1, res.length - 1));
    const varY = ys.reduce((a, y) => a + (y - mean) ** 2, 0) / Math.max(1, ys.length - 1);
    const statRows = stats.map((s) => {
      const vals = R.flatMap((r) => (r.opcoes || []).filter((o) => optType(o) === s).map(optVal));
      const b = beta[sIdx.get(s)];
      const med = quantile(vals, 0.5), hi = quantile(vals, 0.9);
      return { stat: s, n: vals.length, beta: b, perPointPct: Math.exp(b * feat(1)) - 1, medVal: med, p90Val: hi, maxVal: Math.max(...vals), premMed: Math.exp(b * feat(med)) - 1, premP90: Math.exp(b * feat(hi)) - 1 };
    }).sort((a, b) => b.premP90 - a.premP90);
    const itemEff = {};
    items.forEach((id, i) => (itemEff[id] = beta[i]));
    const itemN = {};
    for (const r of R) itemN[r.itemId] = (itemN[r.itemId] || 0) + 1;
    out[slot] = {
      slot, n: R.length, items: items.length, mean, sd, r2: varY ? 1 - (sd * sd) / varY : null,
      stats: statRows, statBeta: Object.fromEntries(stats.map((s) => [s, beta[sIdx.get(s)]])),
      refBeta: beta[REF], cardBeta: beta[CARD], otherBeta: beta[OTHER], itemEff, itemN,
      medianUnit: Math.exp(quantile(ys, 0.5)),
    };
  }
  return out;
}

/* Fair (competitive) price of one item with given runes. Returns null when the slot has no model. */
export function fairValue(models, { itemId, slot, refino, cartas, opcoes }) {
  const m = models[slot];
  if (!m) return null;
  let lp = m.mean + (m.itemEff[itemId] ?? 0);
  const parts = [];
  let other = 0;
  for (const o of opcoes || []) {
    const t = optType(o); if (!t) continue;
    const b = m.statBeta[t];
    if (b == null) { other++; continue; }
    const v = optVal(o);
    lp += b * feat(v); parts.push({ stat: t, value: v, pct: Math.exp(b * feat(v)) - 1 });
  }
  if (other) { lp += (m.otherBeta || 0) * other; parts.push({ stat: 'outras runas (raras)', value: other, pct: Math.exp((m.otherBeta || 0) * other) - 1 }); }
  if (refino) { lp += (m.refBeta || 0) * refino; parts.push({ stat: 'refino', value: refino, pct: Math.exp((m.refBeta || 0) * refino) - 1 }); }
  if (hasCard(cartas)) { lp += m.cardBeta || 0; parts.push({ stat: 'carta', value: 1, pct: Math.exp(m.cardBeta || 0) - 1 }); }
  const known = m.itemN[itemId] || 0;
  const base = Math.exp(m.mean + (m.itemEff[itemId] ?? 0));
  return { value: Math.exp(lp), base, low: Math.exp(lp - m.sd / 2), high: Math.exp(lp + m.sd / 2), parts, itemListings: known, confidence: known >= 8 ? 'alta' : known >= 3 ? 'média' : 'baixa', slot };
}

/* 1-D logistic regression (Newton), y in {0,1}: P(y=1) = σ(a + b·x). */
export function logistic(xs, ys, iters = 25) {
  let a = 0, b = 0;
  for (let it = 0; it < iters; it++) {
    let ga = 0, gb = 0, haa = 1e-6, hab = 0, hbb = 1e-6;
    for (let i = 0; i < xs.length; i++) {
      const p = 1 / (1 + Math.exp(-(a + b * xs[i]))), e = ys[i] - p, w = p * (1 - p);
      ga += e; gb += e * xs[i]; haa += w; hab += w * xs[i]; hbb += w * xs[i] * xs[i];
    }
    const det = haa * hbb - hab * hab || 1e-12;
    a += (hbb * ga - hab * gb) / det; b += (haa * gb - hab * ga) / det;
  }
  return { a, b };
}
