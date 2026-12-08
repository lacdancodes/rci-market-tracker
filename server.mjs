// RCI Market Tracker - local dashboard server. No dependencies (Node 18+).
// Serves the dashboard on http://127.0.0.1:8777 and keeps all data as JSON files in ./data.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRunes } from './runes.mjs';
import { slotOf } from './model.mjs';
import { spawn } from 'node:child_process';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUB = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const SNAP = path.join(DATA, 'snapshots');
const PORT = Number(process.env.RCI_PORT || 8777);
const HOST = '127.0.0.1';

fs.mkdirSync(SNAP, { recursive: true });

/* ---------------- storage ---------------- */
const file = (n) => path.join(DATA, n + '.json');
// A file that exists but can't be read must never be silently replaced by an empty default (the next save would wipe
// the real data, e.g. the trade ledger): fall back to the .bak copy, else keep the broken file aside and say so.
function load(n, dflt) {
  const f = file(n);
  if (!fs.existsSync(f)) return dflt;
  for (const p of [f, f + '.bak']) {
    try { if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { console.error(`[dados] ${path.basename(p)} ilegível: ${e.message}`); }
  }
  try { fs.renameSync(f, f + '.corrupt-' + Date.now()); } catch {}
  console.error(`[dados] ${n}.json corrompido e sem .bak bom: guardei o arquivo como .corrupt-* e comecei vazio.`);
  return dflt;
}
// small files that can't be rebuilt from the game keep one backup copy
const BACKUP = new Set(['trades', 'settings', 'queue', 'npc', 'listings', 'events', 'deals', 'flags']);
function save(n, v) {
  const f = file(n), tmp = f + '.tmp';
  if (BACKUP.has(n) && fs.existsSync(f)) { try { fs.copyFileSync(f, f + '.bak'); } catch {} }
  fs.writeFileSync(tmp, JSON.stringify(v));
  try { fs.renameSync(tmp, f); } catch { fs.writeFileSync(f, JSON.stringify(v)); try { fs.unlinkSync(tmp); } catch {} }
}

const DEFAULT_SETTINGS = { delayMs: 350, perPage: 100, deepLimit: 60, deepSold: true, scanMail: false, runeStudy: true, runeStudyHours: 20, watchMin: 60, watch: {}, launchDate: '2026-11-20',
  scanMin: 10, scanGear: 8, netBudget: 150, bag: { listMin: 150000, npcMax: 40000 },
  auto: { on: false, dry: true, fast: true, sellStart: 0.85, sellDrop: 0.12, maxStep: 0.3, raise: true, buyMinRoi: 0.9, everyMin: 75, maxReprice: 4, maxList: 4, maxDay: 60, minNet: 150000, keepFree: 2, autoBuy: true, maxBuysDay: 6, maxSpendDay: 1500000, maxWaiting: 2 },
  lab: { budget: 1000000, maxPositions: 5, maxPerItem: 250000, minSellThrough: 0.3, minMarginPct: 25, maxAgeHours: 24, minRuneDemand: 0.4 },
  // second account ("conta 2"): its own listing slots. Main keeps the pricier deals (resale >= mainMin), the alt buys
  // resale altMin..altMax with its own zeny; main pieces it cannot list (100 new listings / 24 h) are asked to be traded over.
  multi: { on: false, mainId: null, altId: null, altNome: '', dayLimit: 100, reserve: 6, mainMin: 2000000, mainKeepFree: 15, altMin: 500000, altMax: 2000000,
    altMaxBuysDay: 20, altMaxPerItem: 1200000, altKeepZeny: 100000 } };
const db = {
  settings: { ...DEFAULT_SETTINGS, ...load('settings', {}) },
  scans: load('scans', []),            // [{id, at, total, count, query, pages}]
  items: load('items', {}),            // key -> latest list row
  details: load('details', {}),        // 'itemId|refino' -> latest order book / ficha
  listings: load('listings', {}),      // my listings by id (every status ever seen)
  events: load('events', {}),          // my market history events
  counts: load('counts', null),        // my listing counts by status
  history: load('history', {}),        // itemId -> { 'YYYY-MM-DD': {min,max,media,unidades,vendas} }
  mails: load('mails', {}),            // key -> mail + parsed + firstSeen
  syncs: load('syncs', []),            // [{at, market, details, mails, notes}]
  tape: load('tape', {}),              // detected sales from the watch mode, by key
  queue: load('queue', {}),            // repricing queue, by listing id
  trades: load('trades', {}),          // trading lab positions, by id
  npc: load('npc', {}),                // itemId -> { price (zeny per unit the NPC pays), at } learned from the NPC sell window
  deals: load('deals', { list: [], seen: {} }), // deal scanner: alerts (newest first) + listing ids already judged
  flags: load('flags', {}),            // bag item key (itemId|refino|runes) -> 'manter' | 'vender' | 'npc', set on the Mochila badges
  autolog: load('autolog', []),
  cuts: load('cuts', {}),
  alt: load('alt', { listings: {}, events: {}, counts: null, zeny: null, seenAt: 0, nome: '' }),   // conta 2: its own listings + history, kept apart from main's
  lim: load('lim', { created: { main: {}, alt: {} }, hit: {} }),   // listings created per account (not yet in the history) + last "limite-de-listagens"
  alerts: load('alerts', { list: [], seen: {} }),                    // sales / buys / transfer requests shown in the game tabs
  relist: load('relist', {}),          // repriced items whose relisting failed (cancelled, not back on sale yet) -> retried each cycle               // fast-sell: last value/age-based price move per item (itemId|refino|runes) -> {at, from, to}        // autopilot: what it planned/did (newest first)
};
queueMicrotask(() => { linkTrades(); linkTrades(Date.now(), 'alt'); save('trades', db.trades); });

/* Official server launch: everything before it is beta economy and must not shape prices or stats.
   Data stays on disk; it is filtered out of every calculation and view. Midnight in Brazil (UTC-3). */
const launchAt = () => Date.parse((db.settings.launchDate || '2026-11-20') + 'T03:00:00Z');
const liveListings = () => Object.values(db.listings).filter((l) => l.status === 'ATIVA' || (l.criadaEm || l.firstSeen || 0) >= launchAt());
const liveEvents = () => Object.values(db.events).filter((e) => (e.em || 0) >= launchAt());
const liveHistory = (h) => Object.fromEntries(Object.entries(h || {}).filter(([dia]) => Date.parse(dia + 'T12:00:00Z') >= launchAt()));
const runes = createRunes({ DATA, load, save, getItems: () => db.items, getListings: liveListings, getDetails: () => db.details, getTape: () => Object.values(db.tape).filter((t) => (t.at || 0) >= launchAt()), getEvents: liveEvents });

// In-memory series of our own snapshots: key -> [{at, min, avg7, anuncios, vendas7d}]
const series = new Map();
function addSnapshotToSeries(scan, rows) {
  for (const r of rows) {
    if (!series.has(r.k)) series.set(r.k, []);
    series.get(r.k).push({ at: scan.at, min: r.min, avg7: r.avg7, anuncios: r.anuncios, vendas7d: r.vendas7d });
  }
}
for (const s of db.scans) {
  try { addSnapshotToSeries(s, JSON.parse(fs.readFileSync(path.join(SNAP, s.id + '.json'), 'utf8'))); } catch {}
}

/* ---------------- mail parsing ---------------- */
const num = (s) => (s == null ? null : Number(String(s).replace(/\./g, '').replace(',', '.')));
export function parseMail(m) {
  const body = String(m.corpo || '').replace(/\s+/g, ' ').trim();
  let r = body.match(/Você vendeu (.+?)(?: x(\d+))? por ([\d.]+) zeny no Marketplace\.(?: A taxa de ([\d.]+) zeny.*?retire ([\d.]+) zeny)?/i);
  if (r) {
    const qty = r[2] ? Number(r[2]) : 1, gross = num(r[3]);
    const fee = r[4] != null ? num(r[4]) : Math.round(gross * 0.05);
    const net = r[5] != null ? num(r[5]) : gross - fee;
    return { kind: 'sale', item: r[1].trim(), qty, gross, fee, net, unit: Math.round(gross / qty) };
  }
  r = body.match(/Você comprou (.+?)(?: x(\d+))?(?: por ([\d.]+) zeny)? no Marketplace/i);
  if (r) return { kind: 'purchase', item: r[1].replace(/\s*\([^)]*\)\s*$/, '').trim(), qty: r[2] ? Number(r[2]) : 1, gross: num(r[3]) };
  r = body.match(/O anúncio de (.+?) foi cancelado/i);
  if (r) return { kind: 'cancel', item: r[1].trim() };
  if (/não foi criado/i.test(body)) return { kind: 'returned' };
  return { kind: 'other' };
}
function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}
const normName = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/^\+\d+\s*/, '').replace(/\s*\[[^\]]*\]\s*/g, ' ').replace(/\s+/g, ' ').trim();
function nameIndex() {
  const idx = new Map();
  for (const it of Object.values(db.items)) if (it.moeda === 'ZENY' || !idx.has(normName(it.nome))) idx.set(normName(it.nome), it.itemId);
  return idx;
}

/* ---------------- ingest ---------------- */
function ingestMarket(p) {
  const at = p.at || Date.now();
  const id = (db.scans.at(-1)?.id || 0) + 1;
  const rows = [];
  for (const g of p.items || []) {
    const k = `${g.itemId}|${g.moeda || 'ZENY'}`;
    const prev = db.items[k];
    db.items[k] = { ...g, key: k, firstSeen: prev?.firstSeen || at, lastSeen: at };
    rows.push({ k, min: g.menorUnitarioMinor ?? null, avg7: g.media7DiasMinor ?? null, anuncios: g.anuncios ?? null, vendas7d: g.vendas7Dias ?? null, neg: g.negociacoes ?? null, var: g.variacaoPercentual ?? null });
  }
  const scan = { id, at, total: p.total ?? null, count: rows.length, query: p.query || null, pages: p.pages ?? null };
  fs.writeFileSync(path.join(SNAP, id + '.json'), JSON.stringify(rows));
  db.scans.push(scan);
  addSnapshotToSeries(scan, rows);
  save('scans', db.scans); save('items', db.items);
  return { scanId: id, count: rows.length };
}

function ingestDetail(p) {
  const id = String(p.itemId);
  const refino = Number(p.refino || 0);
  const d = p.data || {};
  db.details[`${id}|${refino}`] = { itemId: Number(id), refino, at: p.at || Date.now(), ficha: d.ficha || null, vendedores: d.vendedores || [], compradores: d.compradores || [], anuncios: d.anuncios || [], variacoes: d.variacoes || [], resumo: d.resumo || null };
  const h = (db.history[id] ||= {});
  for (const x of d.historico || []) h[x.dia] = { min: x.minMinor, max: x.maxMinor, media: x.mediaMinor, unidades: x.unidades, vendas: x.vendas };
  return { itemId: Number(id) };
}

function ingestMails(p) {
  const at = p.at || Date.now();
  let added = 0;
  for (const m of p.mails || []) {
    const key = `${m.id}|${hash((m.titulo || '') + '\n' + (m.corpo || ''))}`;
    if (db.mails[key]) { db.mails[key].lastSeen = at; continue; }
    db.mails[key] = { key, ...m, parsed: parseMail(m), firstSeen: at, lastSeen: at };
    added++;
  }
  save('mails', db.mails);
  return { added, total: Object.keys(db.mails).length };
}

// acct 'alt' = conta 2: its listings and history live in db.alt, never mixed into main's
function ingestMine(p, acct = 'main') {
  const at = p.at || Date.now();
  const st = acct === 'alt' ? db.alt : db;
  // Listings: an ad no longer returned as ATIVA keeps its last status until seen again.
  const activeNow = new Set();
  for (const l of p.listings || []) {
    const prev = st.listings[l.id];
    st.listings[l.id] = { ...prev, ...l, firstSeen: prev?.firstSeen || at, lastSeen: at };
    if (l.status === 'ATIVA') activeNow.add(l.id);
  }
  if (p.complete) for (const l of Object.values(st.listings)) if (l.status === 'ATIVA' && !activeNow.has(l.id)) l.status = 'SUMIU';
  let added = 0; const sales = [];
  for (const e of p.events || []) {
    const k = `${e.tipo}|${e.em}|${e.listagemId || ''}`;
    if (!st.events[k]) { st.events[k] = { key: k, ...e }; added++; if (e.tipo === 'VENDA') sales.push(e); }
  }
  if (p.counts) st.counts = { ...p.counts, at };
  linkTrades(at, acct);
  saleAlerts(acct, sales);
  save('trades', db.trades);
  if (acct === 'alt') save('alt', db.alt);
  else { save('listings', db.listings); save('events', db.events); save('counts', db.counts); }
  return { listings: (p.listings || []).length, eventsAdded: added };
}

/* ---------------- accounts (conta 2) ---------------- */
const multiCfg = () => ({ ...DEFAULT_SETTINGS.multi, ...(db.settings.multi || {}) });
const acctOfT = (t) => t.acct || 'main';
const numKeyOf = (id, ref, o) => id + '|' + (ref || 0) + '#' + (o || []).map((x) => String(x.texto || x).replace(/[^0-9+%-]/g, '')).sort().join('|');
/* Which account a game tab is. Old game code sends no account -> main, as before. The main account is recognised by
   its listings (their ids are already in main's records); any other character becomes conta 2, active only when
   "multi" is switched on. A third character is ignored ('off'). */
function roleOf(acct, ids) {
  if (acct == null || acct === '') return 'main';
  acct = String(acct);
  const m = { ...(db.settings.multi || {}) };
  if (m.mainId === acct) return 'main';
  if (m.altId === acct) return multiCfg().on ? 'alt' : 'off';
  if (!m.mainId) {
    if (!Array.isArray(ids)) return 'main';   // nothing to tell by yet: behave as before
    const active = Object.values(db.listings).some((l) => l.status === 'ATIVA');
    if (ids.some((id) => db.listings[id]) || !active) { db.settings.multi = { ...m, mainId: acct }; save('settings', db.settings); return 'main'; }
  }
  if (!m.altId) { db.settings.multi = { ...m, altId: acct }; save('settings', db.settings); return multiCfg().on ? 'alt' : 'off'; }
  return 'off';
}
const altOnline = () => Date.now() - (db.alt.seenAt || 0) < 2 * 36e5;
/* New listings left in the game's rolling 24 h limit (100 per account): the history's LISTAGEM events plus the ones
   created since the last history read. A "limite-de-listagens" answer in the last 30 min means none left, whatever the count says. */
function listBudget(acct) {
  const M = multiCfg(), now = Date.now(), E = acct === 'alt' ? db.alt.events : db.events;
  const ids = new Set(Object.values(E).filter((e) => e.tipo === 'LISTAGEM' && now - (e.em || 0) < 864e5).map((e) => e.listagemId || e.key));
  const C = ((db.lim.created ||= {})[acct] ||= {});
  for (const [id, t] of Object.entries(C)) { if (now - t > 864e5) delete C[id]; else ids.add(id); }
  const hit = (db.lim.hit || {})[acct] || 0;
  let left = M.dayLimit - ids.size;
  if (now - hit < 30 * 60000) left = Math.min(left, 0);
  return { used: ids.size, left, limit: M.dayLimit, hitAt: hit || null };
}
const kz = (v) => v >= 1e6 ? (v / 1e6).toFixed(v >= 1e7 ? 0 : 2).replace(/\.?0+$/, '').replace('.', ',') + 'M' : Math.round(v / 1000) + 'k';
function pushAlert(acct, kind, text, key) {
  const A = db.alerts;
  if (key && A.list.some((a) => a.key === key)) return;
  A.list.unshift({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), at: Date.now(), acct, kind, text, key: key || null });
  A.list = A.list.slice(0, 200);
  save('alerts', A);
}
// a sale in the history -> one alert (only recent ones: the first read of an account brings its whole history)
function saleAlerts(acct, sales) {
  for (const e of sales) {
    if (Date.now() - (e.em || 0) > 6 * 36e5) continue;
    const t = Object.values(db.trades).find((x) => x.newListingId && x.newListingId === e.listagemId);
    const nome = t?.nome || String(e.resumo || '').replace(/^Vendido:\s*/, '') || 'item';
    pushAlert(acct, 'venda', `💰 Vendido${acct === 'alt' ? ' (conta 2)' : ''}: ${nome} por ${kz(e.valorMinor || 0)}${t && t.buyPrice ? ` · lucro ${kz((e.valorMinor || 0) - t.buyPrice)}` : ''}`, 'venda|' + e.listagemId);
  }
}

/* Trading lab: link each position to its relisted listing (same item and price, listed after the purchase; runes break ties,
   since the inventory and the market word some runes differently), then close it with the real net once that listing sells.
   Each account's positions are linked only to that account's own listings and history. */
function linkTrades(at = Date.now(), acct = 'main') {
  const rkey = (o) => (o || []).map((x) => String(x.texto || '').replace(/[^0-9+%-]/g, '')).sort().join('|');
  const LS = acct === 'alt' ? db.alt.listings : db.listings, EV = acct === 'alt' ? db.alt.events : db.events;
  const mineT = Object.values(db.trades).filter((t) => acctOfT(t) === acct);
  for (const t of mineT) {
    if (t.newListingId || t.status !== 'anunciado') continue;
    const used = new Set(Object.values(db.trades).map((x) => x.newListingId).filter(Boolean));
    const c = Object.values(LS).filter((l) => !used.has(l.id) && l.itemId === t.itemId && l.precoMinor === t.targetPrice && (l.criadaEm || 0) >= (t.boughtAt || t.openedAt) - 60000);
    const m = c.find((l) => rkey(l.opcoes) === rkey(t.opcoes)) || (c.length === 1 ? c[0] : null);
    if (m) { t.newListingId = m.id; t.opcoes = m.opcoes; }
  }
  // Positions you listed yourself (any price), or relisted after cancelling: same item + same runes, listed after the
  // purchase. Without this the autopilot keeps trying to list an item that is already on sale or sold (2026-12-03:
  // 4 positions sold or listed by hand stayed "comprado" and failed every cycle with "ainda no Correio?").
  for (const t of mineT) {
    if (!['comprado', 'anunciado'].includes(t.status) || !(t.opcoes || []).length) continue;
    const cur = t.newListingId && LS[t.newListingId];
    if (cur && cur.status !== 'CANCELADA') continue;
    const used = new Set(Object.values(db.trades).filter((x) => x !== t).map((x) => x.newListingId).filter(Boolean));
    const since = (t.boughtAt || t.openedAt || 0) - 60000;
    const c = Object.values(LS).filter((l) => !used.has(l.id) && l.id !== t.listingId && l.id !== t.newListingId && l.id !== t.prevListingId && !(t.transfer && t.transfer.state === 'pedido') && l.itemId === t.itemId && (l.criadaEm || 0) >= since
      && l.status !== 'CANCELADA' && rkey(l.opcoes) === rkey(t.opcoes)).sort((a, b) => (b.criadaEm || 0) - (a.criadaEm || 0));
    if (!c.length) continue;
    const m = c[0];
    Object.assign(t, { newListingId: m.id, opcoes: m.opcoes, status: 'anunciado', listedAt: m.criadaEm, targetPrice: m.precoMinor, note: `Anunciado por você a ${m.precoMinor} (ligado pelo item e runas)` });
    delete t.listTries; delete t.listTriedAt;
  }
  for (const t of mineT) {
    if (!t.newListingId || t.status === 'vendido') continue;
    const l = LS[t.newListingId];
    if (l && l.status === 'VENDIDA') {
      const ev = Object.values(EV).find((e) => e.tipo === 'VENDA' && e.listagemId === t.newListingId);
      t.status = 'vendido'; t.soldAt = ev?.em || at; t.net = ev?.valorMinor ?? l.liquidoMinor ?? Math.round((l.precoMinor || 0) * 0.95); t.profit = t.net - t.buyPrice;
    }
  }
  const evs = Object.values(EV);
  for (const t of mineT) {
    // the market's own history is the truth: a COMPRA event means the buy went through even if the command reported
    // a failure (session dropped mid-way), and a VENDA event closes the position even if its listing was never linked
    if ((t.status === 'falhou' || t.status === 'comprando') && !t.boughtAt) {
      const ev = evs.find((e) => e.tipo === 'COMPRA' && e.listagemId === t.listingId);
      if (ev) { t.status = 'comprado'; t.boughtAt = ev.em; t.note = 'Compra confirmada pelo histórico do mercado: colete no Correio e anuncie.'; }
    }
    if (t.newListingId && t.status !== 'vendido') {
      const ev = evs.find((e) => e.tipo === 'VENDA' && e.listagemId === t.newListingId);
      if (ev) { t.status = 'vendido'; t.soldAt = ev.em; t.net = ev.valorMinor ?? t.net; t.profit = t.net - t.buyPrice; }
    }
  }
  // A position whose listing was cancelled (a price change) and never came back: the relist failed for good (limit of
  // 100 listings/24 h) or the game tab was closed between the cancel and the relist. It is in the bag, off sale: list it
  // again (or, with conta 2 and main at its limit, ask for the trade). (2026-12-04: Claymore, Tridente and Anel de
  // Diamante sat cancelled for hours, still marked "anunciado".) Not while a relist of it is still being retried.
  const relisting = new Set(Object.values(db.relist).filter((e) => (e.tries || 0) < 12 && e.tradeId).map((e) => e.tradeId));
  for (const t of mineT) {
    if (t.status !== 'anunciado' || !t.newListingId || relisting.has(t.id)) continue;
    const l = LS[t.newListingId];
    if (!l || l.status !== 'CANCELADA') continue;
    Object.assign(t, { status: 'comprado', prevListingId: t.newListingId, newListingId: null, note: 'Anúncio cancelado num ajuste e não voltou: na mochila, anunciar de novo' });
    delete t.listTries; delete t.listTriedAt;
  }
}

/* Watch-mode sales: one row per item-sale event; `listing` (when present) is the exact listing that sold, with its runes. */
function ingestTape(p) {
  let added = 0;
  for (const x of p.sales || []) {
    if (x.unit == null) continue;
    const key = `${x.itemId}|${x.at}|${x.unit}`;
    if (db.tape[key]) continue;
    const l = x.listing || null;
    db.tape[key] = { key, itemId: x.itemId, nome: x.nome, categoria: x.categoria, tipo: x.tipo, at: x.at, unit: x.unit, count: x.count || 1,
      from: x.from, to: x.to, matched: !!l, listingId: l?.id || null, refino: l?.refino ?? null, cartas: l?.cartas || null, opcoes: l?.opcoes || null,
      listedAt: l?.criadaEm || null, vanished: x.vanished ?? null };
    added++;
  }
  // keep the market rows of items that changed up to date (no snapshot: snapshots stay one per full sync)
  for (const g of p.items || []) { const k = `${g.itemId}|${g.moeda || 'ZENY'}`; if (db.items[k]) db.items[k] = { ...db.items[k], ...g, lastSeen: p.at || Date.now() }; }
  save('tape', db.tape); save('items', db.items);
  if (added) runes.refresh();
  return { added, total: Object.keys(db.tape).length };
}

/* ---------------- AI strategy brief (runs the local Claude Code CLI; no API key) ---------------- */
const BRIEFS = path.join(DATA, 'briefs');
fs.mkdirSync(BRIEFS, { recursive: true });
let briefRunning = false;

function briefPrompt({ digest, focus, lang }) {
  const en = lang === 'en';
  return [
    en ? 'You are a market analyst for the game Ragnarok Online Classic Idle (Brazilian server; item names stay in Portuguese).'
       : 'Você é um analista de mercado do jogo Ragnarok Online Classic Idle (servidor brasileiro).',
    en ? 'Below is a JSON digest from the player’s market tracker. Work ONLY from these numbers; never invent prices. Prices are in zeny.'
       : 'Abaixo há um resumo em JSON do rastreador de mercado do jogador. Use SOMENTE estes números; nunca invente preços. Preços em zeny.',
    en ? 'Write a concise strategy brief in Markdown (max ~700 words) with these sections:' : 'Escreva um briefing de estratégia conciso em Markdown (máx. ~700 palavras) com estas seções:',
    en ? '1. "Do today": the 3-6 most valuable actions on the player’s active listings (reprice to X, relist, hold, pull), each with the numbers that justify it.'
       : '1. "Fazer hoje": as 3-6 ações de maior valor nos anúncios ativos do jogador (reprecificar para X, relistar, segurar, retirar), cada uma com os números que a justificam.',
    en ? '2. "Slots and runes": which slots/runes sell (sell-through, real sales) and which are saturated; what to keep, sell or farm.'
       : '2. "Slots e runas": quais slots/runas vendem (giro, vendas reais) e quais estão saturados; o que guardar, vender ou farmar.',
    en ? '3. "Opportunities": at most 5 resale candidates worth checking, with the risk of each.' : '3. "Oportunidades": no máximo 5 candidatos de revenda que valem conferir, com o risco de cada um.',
    en ? '4. "Uncertainty": what in the data is weak (assumed parameters, thin slots, few detected sales) and how it affects the advice.'
       : '4. "Incertezas": o que nos dados é fraco (parâmetros assumidos, slots com poucos dados, poucas vendas detectadas) e como isso afeta os conselhos.',
    en ? 'Notes: "fair" values are model estimates from asks, capped by real sales and same-slot substitutes; "suggested" = highest price with the target chance of selling within the patience window. Asking prices are not sales: prefer real-sale evidence (avg7, lastSale, detected sales) when they disagree.'
       : 'Notas: valores "fair" são estimativas do modelo a partir de pedidos, limitadas por vendas reais e substitutos do mesmo slot; "suggested" = maior preço com a chance alvo de vender dentro da paciência. Pedidos não são vendas: prefira evidência de venda real (avg7, lastSale, vendas detectadas) quando discordarem.',
    focus ? (en ? 'The player also asks: ' : 'O jogador também pergunta: ') + focus : '',
    '', '```json', JSON.stringify(digest), '```',
  ].filter((x) => x !== '').join('\n');
}

function runClaude(prompt, model) {
  return new Promise((resolve) => {
    const args = ['-p', '--output-format', 'text', '--max-turns', '1', '--disallowedTools', 'Bash,PowerShell,Edit,Write,Read,WebFetch,WebSearch,Glob,Grep,NotebookEdit'];
    // the CLI runs through a shell: only a plain model name may get into its arguments
    if (model && /^[\w.\-\[\]]{1,64}$/.test(String(model))) args.push('--model', String(model));
    // If this server was started from inside a Claude session, drop that session's variables so the CLI uses
    // the user's own login instead of trying (and failing) to reuse the host session's auth.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDECODE|CLAUDE_CODE_|CLAUDE_AGENT_SDK_|CLAUDE_PID|CLAUDE_PREVIEW_|ANTHROPIC_BASE_URL$)/.test(k)));
    const child = spawn(process.platform === 'win32' ? 'claude.cmd' : 'claude', args, { cwd: BRIEFS, shell: process.platform === 'win32', env });
    let out = '', err = '';
    const timer = setTimeout(() => { child.kill(); err += '\n(tempo esgotado após 5 min)'; }, 5 * 60e3);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: String(e.message || e) }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const text = out.trim();
      const all = (text + '\n' + err).trim();
      if (code === 0 && text && !/failed to authenticate|please run \/login|not logged in/i.test(text)) resolve({ ok: true, text });
      else resolve({ ok: false, error: all.slice(-1500) || 'exit ' + code, auth: /authenticat|login|oauth/i.test(all) });
    });
    child.stdin.end(prompt);
  });
}

/* Lowest price in the scan before the latest one, per item key. */
function prevMins() {
  const out = {};
  for (const [k, arr] of series) if (arr.length > 1) out[k] = arr[arr.length - 2].min;
  return out;
}

/* Model fair value + base sell rate for my active and sold gear listings. */
function myFair() {
  const out = {};
  for (const l of [...Object.values(db.listings), ...Object.values(db.alt.listings)]) {   // both accounts
    if (l.status !== 'ATIVA' && l.status !== 'VENDIDA') continue;
    if (!['armas', 'armaduras', 'acessorios'].includes(l.categoria)) continue;
    const f = runes.fair({ ...l, qtd: l.quantidade });
    if (f) out[l.id] = { ...f, hazard: runes.baseHazard(l.itemId) };
  }
  return out;
}

/* Plan handed to the sync script: which items to deep-scan. */
function syncPlan() {
  const s = db.settings;
  const ids = new Set(Object.keys(s.watch || {}).map(Number));
  for (const l of Object.values(db.listings)) if (l.status === 'VENDIDA' && l.itemId) ids.add(l.itemId);
  if (s.deepSold) {
    const idx = nameIndex();
    const sold = Object.values(db.mails).filter((m) => m.parsed?.kind === 'sale' || m.parsed?.kind === 'cancel')
      .sort((a, b) => b.firstSeen - a.firstSeen);
    for (const m of sold) { const id = idx.get(normName(m.parsed.item)); if (id) ids.add(id); }
  }
  return { delayMs: s.delayMs, perPage: s.perPage, scanMail: s.scanMail, watchMin: Number(s.watchMin) || 0, runeStudy: !!s.runeStudy && runes.due(s.runeStudyHours || 20), deepIds: [...ids].slice(0, s.deepLimit),
    scan: scanTargets(), netBudget: Number(s.netBudget) || 150, auto: { ...autoCfg() }, bag: bagCfg() };
}

/* Deal scanner plan. The game tab follows the market's "Mais recentes" list and opens only items that just got new
   listings: gear with 14+ sales a week worth 150k+ on average (most valuable first, a few per cycle), and stackables
   (cards, consumables, costumes) whose cheapest ask is 10%+ under fungRef = their last-3-days average sale.
   schedule = [fromUTC, toUTC, minutes]: the market's daily rhythm from 3 days of data (busy 16-03 UTC, quiet 05-12). */
function scanTargets() {
  const s = db.settings, fresh = Date.now() - 2 * 864e5, today = new Date().toISOString().slice(0, 10), from = new Date(Math.max(Date.now() - 3 * 864e5, launchAt())).toISOString().slice(0, 10);
  const fungRef = {};
  for (const i of Object.values(db.items)) {
    if (i.moeda !== 'ZENY' || (i.lastSeen || 0) < fresh || !['cartas', 'consumiveis', 'visuais'].includes(i.categoria) || (i.vendas7Dias || 0) < 14 || (i.media7DiasMinor || 0) < 250000) continue;
    const days = Object.entries(db.history[i.itemId] || {}).filter(([d, h]) => d >= from && d < today && h.unidades > 0).map(([, h]) => h);
    const u = days.reduce((a, h) => a + h.unidades, 0);
    fungRef[i.itemId] = u >= 6 ? Math.round(days.reduce((a, h) => a + h.media * h.unidades, 0) / u) : i.media7DiasMinor;
  }
  return { on: (Number(s.scanMin) || 0) > 0, schedule: s.scanSchedule || [[16, 3, 10], [3, 5, 20], [5, 12, 60], [12, 16, 20]], maxPages: 4, maxGear: s.scanGear || 8,
    gearMinSales: 14, gearMinAvg: 150000, fungRef };
}

/* ---------------- http ---------------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml' };
function send(res, code, body, type = 'application/json') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > 50e6) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

/* ---------- bag advisor: for each bag item, is it worth listing, or should it go to the NPC to free space? ----------
   Market value = rune model (fair), capped by the cheapest listing that is equal or better (same runes, values >= ours):
   nobody pays more than that. Thresholds follow the hybrid plan: list only what nets 150k+. */
// thresholds are editable from the game's island (Ajustes): sell on the market from listMin net, NPC under npcMax
const bagCfg = () => ({ listMin: 150000, npcMax: 40000, ...(db.settings.bag || {}) });

/* Zeny price index: how much the SAME items cost from one day to the next (chained, median of per-item ratios, so a
   few wild sales don't move it). Per item and day it uses the market's own daily average (history, when both days have
   ≥2 sales) or else the median of the sales we saw (tape). 100 = first day with enough data. Above 100 = zeny buys less. */
const GEAR_CATS = new Set(['armas', 'armaduras', 'acessorios']);
function priceIndex() {
  const day = (t) => new Date(t).toISOString().slice(0, 10);
  const today = day(Date.now());
  const catOf = (id) => (db.items[id + '|ZENY'] || {}).categoria;
  const tape = {};      // id -> day -> [unit]
  const cats = {};
  for (const t of Object.values(db.tape)) {
    if (!(t.unit > 0)) continue;
    const d = day(t.at); if (d >= today) continue;            // today is incomplete
    ((tape[t.itemId] ||= {})[d] ||= []).push(t.unit); cats[t.itemId] ||= t.categoria;
  }
  const med = (a) => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const hist = (id, d) => { const h = db.history[id] && db.history[id][d]; return h && h.media > 0 && h.vendas >= 2 ? h.media : null; };
  const ids = new Set([...Object.keys(tape), ...Object.keys(db.history)].map(Number));
  const days = [...new Set([...Object.values(tape).flatMap((o) => Object.keys(o)), ...Object.values(db.history).flatMap((o) => Object.keys(o))])].filter((d) => d < today).sort();
  const groups = { gear: (c) => GEAR_CATS.has(c), stack: (c) => !GEAR_CATS.has(c) };
  const out = {};
  for (const [g, inG] of Object.entries(groups)) {
    const series = []; let idx = null;
    for (let i = 1; i < days.length; i++) {
      const a = days[i - 1], b = days[i], r = [];
      for (const id of ids) {
        if (!inG(cats[id] || catOf(id))) continue;
        let x = hist(id, a), y = hist(id, b);
        if (x == null || y == null) { const ta = tape[id] && tape[id][a], tb = tape[id] && tape[id][b]; x = ta && ta.length ? med(ta) : null; y = tb && tb.length ? med(tb) : null; }
        if (x > 0 && y > 0) r.push(Math.log(y / x));
      }
      // launch days had a handful of items: start only once 10+ items repeat across two days
      if (r.length < (idx == null ? 10 : 5)) { if (idx != null) series.push({ day: b, idx: Math.round(idx * 10) / 10, n: r.length, thin: true }); continue; }
      if (idx == null) { idx = 100; series.push({ day: a, idx, n: r.length }); }
      idx *= Math.exp(med(r));
      series.push({ day: b, idx: Math.round(idx * 10) / 10, n: r.length, dayPct: Math.exp(med(r)) - 1 });
    }
    out[g] = series;
  }
  // whole market = gear and stackables weighted equally (a plain median over everything is mostly unchanged gear asks = 0%)
  { const all = []; let idx = null;
    const at = (g, d) => out[g].find((p) => p.day === d && !p.thin && p.dayPct != null);
    for (const d of [...new Set([...out.gear, ...out.stack].map((p) => p.day))].sort()) {
      const a = at('gear', d), b = at('stack', d), xs = [a, b].filter(Boolean);
      if (!xs.length) { if (idx != null) all.push({ day: d, idx: Math.round(idx * 10) / 10, n: 0, thin: true }); continue; }
      if (idx == null) { idx = 100; all.push({ day: [...out.gear, ...out.stack].filter((p) => p.day < d).map((p) => p.day).sort().pop() || d, idx, n: 0 }); }
      const lg = xs.reduce((t, p) => t + Math.log(1 + p.dayPct), 0) / xs.length; idx *= Math.exp(lg);
      all.push({ day: d, idx: Math.round(idx * 10) / 10, n: xs.reduce((t, p) => t + p.n, 0), dayPct: Math.exp(lg) - 1 });
    }
    out.all = all; }
  // MVP coin: the one liquid "store of value" item, plain daily median
  const coinDays = [...new Set([...Object.keys(tape[9004000] || {}), ...Object.keys(db.history[9004000] || {})])].filter((d) => d < today).sort();
  const coin = coinDays.map((d) => { const h = (db.history[9004000] || {})[d], a = (tape[9004000] || {})[d] || []; return { day: d, price: h && h.media > 0 ? h.media : med(a), n: h ? h.vendas : a.length }; }).filter((x) => x.price > 0);
  const chg = (s, k) => { if (s.length < 2) return null; const last = s[s.length - 1], prev = s.filter((x) => x.day <= day(Date.parse(last.day) - k * 864e5)).pop() || s[0]; return last.idx / prev.idx - 1; };
  return { series: out, coin, week: Object.fromEntries(Object.entries(out).map(([g, s]) => [g, chg(s, 7)])), day: Object.fromEntries(Object.entries(out).map(([g, s]) => [g, chg(s, 1)])) };
}
const runeParse = (t) => { const s = String(t.texto || t).replace(' variável', ''); const m = s.match(/^(.*?)\s*([+-])\s*(\d+(?:[.,]\d+)?)(%?)$/); return m ? { stat: m[1] + m[4], v: Number(m[3].replace(',', '.')) } : { stat: s, v: 0 }; };
// does listing l have every rune of ours at the same or a higher roll? (extra runes on l are fine: it is still "at least as good")
// runes of the same stat add up in game (ATQ +1 and ATQ +9 = ATQ +10), so compare the totals per stat
const runeSum = (o) => { const m = {}; for (const r of (o || []).map(runeParse)) m[r.stat] = (m[r.stat] || 0) + r.v; return m; };
function atLeast(theirs, ours) {
  const t = runeSum(theirs), o = runeSum(ours);
  return Object.keys(o).every((k) => (t[k] || 0) >= o[k]);
}
// cards arrive as objects ({itemId, nome}) from the market and as numbers from older data
const hasCardIn = (c) => (c || []).some((x) => x && (typeof x === 'object' ? Number(x.itemId) > 0 : Number(x) > 0));
function bagVerdicts(p) {
  const base = p.base || {};
  return (p.items || []).map((x) => {
    const id = Number(x.itemId), qty = x.quantidade || 1, refino = x.refino || 0;
    const b = base[id] || {}, unitBase = Number(b.precoBaseZeny) || 0;
    let unit = unitBase, how = unitBase ? 'preço base do mercado' : 'sem preço de mercado', conf = null;
    if ((x.opcoes || []).length || refino || hasCardIn(x.cartas)) {
      const f = runes.fair({ itemId: id, refino, cartas: x.cartas || [], opcoes: x.opcoes || [], withSubs: false });
      if (f && f.value > 0) { unit = Math.max(f.value, unitBase); how = 'modelo de runas'; conf = f.confidence; }
    }
    // listings to compare with: the item's own order book when it was read after the last rune study (the study can be
    // days old), never a listing we bought ourselves (2026-12-03: a Disfarce bought at 500k was valued at 500k because
    // its own old listing was still in the study, then listed at 425k)
    const bought = new Set(Object.values(db.trades).map((t) => t.listingId).filter(Boolean));
    const studyAt = runes.lastStudy()?.at || 0;
    const dets = Object.values(db.details).filter((d) => d.itemId === id && (d.at || 0) > studyAt);
    const all = (dets.length ? dets.flatMap((d) => (d.anuncios || []).filter((a) => !a.minha && (a.status || 'ATIVA') === 'ATIVA').map((a) => ({ ...a, refino: a.refino ?? d.refino }))) : runes.latestListings(id))
      .filter((l) => !bought.has(l.id));
    const pu = (l) => l.precoMinor / (l.qtd || 1), now = Date.now();
    const mine = runeSum(x.opcoes), stats = Object.keys(mine), nRunes = (x.opcoes || []).length;
    // the floor: copies of this item that ours beats or equals (every rune total of theirs <= ours, refine <= ours) are
    // asking this much right now, so ours is worth at least that. The closest ones count (most of our runes covered);
    // a copy sitting unsold 3+ days counts at 80%. This is what the 3x-average-sale cap missed (Foice de Platina).
    let floor = null, floorL = null;
    if (stats.length) {
      const close = (l) => { const t = runeSum(l.opcoes); return stats.reduce((a, k) => a + Math.min(1, (t[k] || 0) / mine[k]), 0) / stats.length; };
      let weaker = all.filter((l) => (l.opcoes || []).length && (l.refino || 0) <= refino && (!hasCardIn(l.cartas) || hasCardIn(x.cartas)) && atLeast(x.opcoes, l.opcoes))
        .map((l) => ({ l, c: close(l), p: pu(l) * (now - (l.criadaEm || now) > 3 * 864e5 ? 0.8 : 1) })).filter((w) => w.c >= 0.5);
      const best = Math.max(0, ...weaker.map((w) => w.c));
      weaker = weaker.filter((w) => w.c >= best - 0.05);          // only the closest tier: a looser match must not drag it down
      if (weaker.length) { const w = weaker.reduce((a, b) => (b.p < a.p ? b : a)); floor = w.p; floorL = { price: Math.round(pu(w.l)), opcoes: (w.l.opcoes || []).map((o) => o.texto || o), close: Math.round(w.c * 100) }; }
    }
    // more runes usually ask more: half the median ask of copies with at least as many runes, when no closer evidence exists
    let byCount = null;
    if (nRunes) {
      const same = all.filter((l) => (l.opcoes || []).length >= nRunes && (l.refino || 0) <= refino).map(pu).sort((a, b) => a - b);
      if (same.length >= 3) byCount = { n: same.length, median: Math.round(same[Math.floor((same.length - 1) / 2)]) };
    }
    if (floor != null && floor > unit) { unit = floor; how = `anúncio com runas iguais ou piores pede ${Math.round(floorL.price / 1000)}k`; conf = 'média'; }
    else if (floor == null && byCount && byCount.median * 0.5 > unit) { unit = byCount.median * 0.5; how = `metade da mediana dos anúncios com ${nRunes}+ runas`; conf = 'baixa'; }
    // the real ceiling: the cheapest listing of this item that is at least as good as ours
    const rivals = all.filter((l) => (l.refino || 0) >= refino && (!hasCardIn(x.cartas) || hasCardIn(l.cartas)) && atLeast(l.opcoes, x.opcoes));
    const cheapest = rivals.length ? Math.min(...rivals.map(pu)) : null;
    if (cheapest != null && cheapest < unit) { unit = cheapest; how = 'anúncio igual ou melhor mais barato'; }
    // no listing has the whole combination and no weaker copy sets a floor: nobody pays much more than the runes cost one by one
    if (cheapest == null && floor == null && stats.length >= 2) {
      const pool = all.filter((l) => (l.refino || 0) >= refino);
      const parts = stats.map((k) => { const m = pool.filter((l) => (runeSum(l.opcoes)[k] || 0) >= mine[k]); return m.length ? Math.min(...m.map(pu)) : null; });
      if (parts.every((v) => v != null)) {
        const cap = parts.reduce((a, b) => a + b, 0) * 1.25;   // a little premium for having them together
        if (cap < unit) { unit = cap; how = 'soma das runas à venda separadas (+25%)'; conf = 'baixa'; }
      }
    }
    const { listMin: BAG_LIST, npcMax: BAG_MAYBE } = bagCfg();
    /* Gear is judged by the exact price the autopilot would list it at (2026-12-07, user: the overlay said 950k and the
       piece was listed at 400k): its value (the same rune model the repricer uses) x sellStart, never above 0.97x the
       cheapest equal-or-better copy for sale. The evidence above stays in the tooltip only. */
    let list = null, value = null;
    if (GEAR_C.has(x.categoria) || (!x.categoria && (x.opcoes || []).length)) {
      value = pieceValue({ itemId: id, refino, cartas: x.cartas || [], opcoes: x.opcoes || [] }) || unit;
      const start = autoCfg().sellStart ?? 0.85, capped = cheapest != null && 0.97 * cheapest < start * value;
      const raw = nice(capped ? 0.97 * cheapest : start * value);
      how = capped ? `${Math.round(start * 100)}% do valor (${Math.round(value / 1000)}k), mas há igual ou melhor à venda a ${Math.round(cheapest / 1000)}k` : `${Math.round(start * 100)}% do valor (${Math.round(value / 1000)}k; antes: ${how})`;
      unit = raw; list = Math.max(BAG_LIST || 30000, raw);
    }
    const net = Math.round(unit * qty * 0.95);
    const npcUnit = db.npc[id] ? db.npc[id].price : null, npc = npcUnit != null ? npcUnit * qty : null;
    let v;
    if (x.motivo && /travad/i.test(x.motivo)) v = 'travado';
    else if (x.categoria === 'consumiveis') v = 'uso';
    else if (hasCardIn(x.cartas) && net < BAG_LIST) v = 'carta';           // NPC would eat the card: take it out first
    else if (net >= BAG_LIST) v = 'mercado';
    else if (npc != null && npc >= net) v = 'npc';
    else if (net >= BAG_MAYBE) v = 'talvez';
    else v = 'npc';
    return { key: x.key, v, net, unit: Math.round(unit), list, value: value && Math.round(value), npc, npcUnit, how, conf, cheapest: cheapest && Math.round(cheapest), rivals: rivals.length, stock: b.estoque ?? null, flag: db.flags[x.key] || null, weaker: floorL, byCount };
  });
}

/* ---------- deal scanner: judge the listings the game tab just read (every ~10 min) ----------
   Gear: a new single piece is a deal when it can be relisted just under the cheapest equal-or-better rival listed
   RIGHT NOW (the lab's real resale ceiling) with a big margin after the 5% fee. With no such rival, the rune model is
   the ceiling, capped by what the runes cost one by one. Stackables: the cheapest asks are a deal when they sit 10%+
   under the last 3 days' average sale and the item trades 2+ units a day; only as many units as the market takes in
   about six hours (a quarter of a day's volume), so they can be resold within a day. Nothing is bought here. */
/* Buy guards (2026-12-08 review): main ended up holding 6 Binóculos listed at 2.4-14M while plain ones fell 68% in a
   week and runed ones sold at 1.0-1.3M; the 15M "fair" came from one outlier sale. Skip a deal when we already hold
   enough open copies of the item (2, or 1 per 75 sales/week on very liquid items), or when the resale is far above
   what a liquid item actually trades at. (The game's variacaoPercentual is no crash signal for gear: it compares the
   cheapest plain copy with an average that includes runed sales, so half of all gear reads -40% or worse.) */
const buyRisk = (d, T, cfg) => {
  const m = db.items[d.itemId + '|ZENY'] || {};
  const same = T.filter((t) => t.itemId === d.itemId && !['vendido', 'cancelado', 'falhou'].includes(t.status)).length;
  if (same >= Math.max(cfg.maxSameItem ?? 2, Math.floor((m.vendas7Dias || 0) / 75))) return `já temos ${same} em aberto`;
  if ((m.vendas7Dias || 0) >= 10 && m.media7DiasMinor > 0 && (d.resale || 0) > (cfg.maxOverAvg ?? 4) * m.media7DiasMinor) return `revenda ${Math.round(d.resale / m.media7DiasMinor)}x a média de 7 dias`;
  return null;
};
const DEAL = { minProfit: 60000, minRoi: 1.0, minRoiNoRival: 0.9, topStat: /^(ATQ|ATQ mágico|Crítico|Conjuração|Velocidade de ataque)/, minResale: 150000, minDemand: 0.4, maxAgeH: 24, fungCut: 0.9, fungMinRoi: 0.06, fungMinProfit: 20000 };
// dry = re-judge a saved payload (for tuning): marks nothing as seen, saves nothing
function scanDeals(p, dry = false) {
  const now = Date.now(), seen = dry ? {} : db.deals.seen, out = [], dbg = dry ? (scanDeals.dbg = []) : null;
  if (!dry) { try { fs.writeFileSync(file('deals-last'), JSON.stringify(p)); } catch {} }
  for (const [k, t] of Object.entries(seen)) if (now - t > 4 * 864e5) delete seen[k];
  const itemOf = (id) => db.items[id + '|ZENY'] || {};
  const live = new Map();   // itemId -> Set of listing ids on sale right now (to see how fast deals vanish)
  // the game does not flag our own runed listings as "minha" in this read: skip them by id (they still count as rivals)
  const mine = new Set([...Object.keys(db.listings), ...Object.keys(db.alt.listings), ...Object.values(db.trades).map((t) => t.newListingId).filter(Boolean)]);
  for (const [idS, list] of Object.entries(p.gear || {})) {
    const id = Number(idS), m = itemOf(id);
    live.set(id, new Set(list.map((l) => l.id)));
    for (const l of list) {
      // "seen" = already ALERTED; a listing rejected now is judged again next time (rivals, demand and the model change)
      if (seen[l.id] || mine.has(l.id)) continue;
      if ((l.qtd || 1) !== 1 || (m.vendas7Dias || 0) < 10) continue;
      if (l.criadaEm && now - l.criadaEm > (Number(db.settings.lab?.maxAgeHours) || DEAL.maxAgeH) * 36e5) continue;   // a "bargain" nobody bought in a day rarely is one
      const price = l.precoMinor, refino = l.refino || 0;
      const rivals = list.filter((r) => r.id !== l.id && (r.qtd || 1) === 1 && (r.refino || 0) >= refino && (!hasCardIn(l.cartas) || hasCardIn(r.cartas)) && atLeast(r.opcoes, l.opcoes));
      const cheapest = rivals.length ? Math.min(...rivals.map((r) => r.precoMinor)) : null;
      // value = the rune model (calibrated on real sales, capped by same-slot substitutes and 3x the item's real sales);
      // a cheaper equal-or-better rival only LOWERS it (a lone 10M ask is a wish, not evidence of value)
      const f = runes.fair({ itemId: id, refino, cartas: l.cartas || [], opcoes: l.opcoes || [], rarity: false });   // buying: no rarity premium
      if (!f || !(f.value > 0) || f.confidence === 'baixa') continue;
      const demand = runes.demand(f.slot, l.opcoes);
      if (demand != null && demand < (db.settings.lab?.minRuneDemand ?? DEAL.minDemand)) continue;               // runes nobody is buying right now
      let resale = f.value, how = 'modelo de runas', conf = f.confidence;
      if (cheapest != null && cheapest * 0.97 < resale) { resale = Math.round(cheapest * 0.97); how = 'logo abaixo do rival igual ou melhor mais barato'; }
      if (cheapest == null) {
        how = 'modelo de runas (ninguém vende igual ou melhor)';
        const parts = (l.opcoes || []).map((o) => { const mm = list.filter((r) => r.id !== l.id && (r.refino || 0) >= refino && atLeast(r.opcoes, [o])); return mm.length ? Math.min(...mm.map((r) => r.precoMinor)) : null; });
        if (parts.length >= 2 && parts.every((v) => v != null)) { const cap = parts.reduce((a, b) => a + b, 0) * 1.25; if (cap < resale) { resale = Math.round(cap); how = 'soma das runas vendidas separadas (+25%)'; } }
      }
      resale = Math.round(resale);
      const profit = Math.round(resale * 0.95 - price);
      // tier A: 2+ sellers already ask more for an equal-or-better piece, so relisting ours just under them is the
      // lab's proven pattern. Tier B: the model alone says so: only with a top stat and 2.5x+ upside.
      const tier = rivals.length >= 2 ? 'A' : 'B';
      if (dbg) dbg.push({ id: l.id, tier, price, resale, fair: f.value, profit, how, ops: (l.opcoes || []).map((o) => o.texto).join('/') });
      if (resale < Math.max(DEAL.minResale, bagCfg().listMin) || profit < Math.max(DEAL.minProfit, (tier === 'A' ? DEAL.minRoi : DEAL.minRoiNoRival) * price)) continue;
      if (tier === 'B' && !(l.opcoes || []).some((o) => DEAL.topStat.test(String(o.texto || o)))) continue;
      // a tier-B value that is only a cap (ask cap / 3x real sales) is not evidence: no alert
      if (tier === 'B' && (f.capped || f.bySales)) continue;
      const score = Math.round(profit * (tier === 'A' || rivals.length === 0 ? 1 : 0.7) * Math.min(1, (m.vendas7Dias || 0) / 50));
      if (!dry) seen[l.id] = now;
      out.push({ id: l.id, kind: 'gear', itemId: id, nome: m.nome || '#' + id, icone: m.icone, refino, opcoes: l.opcoes || [], cartas: l.cartas || [], price, precoMinor: price, qty: 1,
        resale, profit, roi: profit / price, fair: f.value, demand, cheapest, rivals: rivals.length, tier, score, how, conf, criadaEm: l.criadaEm || null, vendas7d: m.vendas7Dias || 0, at: now, status: 'aberta' });
    }
  }
  for (const x of p.fung || []) {
    const id = Number(x.itemId), m = itemOf(id);
    // keep the daily history too (same store as the order-book reads)
    const hh = dry ? {} : (db.history[id] ||= {});
    for (const d of x.historico || []) hh[d.dia] = { min: d.minMinor, max: d.maxMinor, media: d.mediaMinor, unidades: d.unidades, vendas: d.vendas };
    const book = (x.anuncios || []).filter((a) => !mine.has(a.id)).map((a) => ({ id: a.id, qtd: a.qtd || 1, unit: a.precoMinor / (a.qtd || 1), criadaEm: a.criadaEm })).sort((a, b) => a.unit - b.unit);
    live.set(id, new Set(book.map((a) => a.id)));
    // calendar windows (the game lists only days that had sales), never before launch, without today's partial day
    const dayStr = (t) => new Date(t).toISOString().slice(0, 10), today = dayStr(now);
    const win = (days) => (x.historico || []).filter((d) => d.unidades > 0 && d.dia >= dayStr(Math.max(now - days * 864e5, launchAt())) && d.dia < today);
    const vw = (a) => { const u = a.reduce((s, d) => s + d.unidades, 0); return u ? a.reduce((s, d) => s + d.mediaMinor * d.unidades, 0) / u : 0; };
    const h = win(3), h7 = win(7);
    const units = h.reduce((s, d) => s + d.unidades, 0), perDay = units / 3;
    if (h.length < 2 || perDay < 2 || !book.length) continue;
    const vwap = vw(h);
    const lastDay = h[h.length - 1].mediaMinor;
    if (lastDay < vwap * 0.85) continue;                                  // falling knife: the average is stale
    if (vwap < 0.8 * vw(h7)) continue;                                    // a slide over the whole week (Asas Azuis de Fada 2M -> 0.3M)
    const cut = vwap * DEAL.fungCut, next = book.find((a) => a.unit > cut);
    const resale = Math.round(Math.min(vwap, next ? next.unit - 1 : vwap));
    let room = Math.max(1, Math.floor(perDay * 0.25)); const pick = [];
    for (const a of book) {
      if (a.unit > cut || room <= 0) break;
      if (a.unit < vwap * 0.5) continue;                                   // a dip that deep is usually news, not a bargain (backtest: -5% median)
      const per = resale * 0.95 - a.unit;
      if (per < Math.max(DEAL.fungMinRoi * a.unit, DEAL.fungMinProfit)) break;
      const q = Math.min(a.qtd, room); pick.push({ id: a.id, unit: Math.round(a.unit), qtd: q, of: a.qtd }); room -= q;
    }
    if (!pick.length || pick.some((a) => seen[a.id])) continue;
    if (!dry) for (const a of pick) seen[a.id] = now;
    const qty = pick.reduce((s, a) => s + a.qtd, 0), cost = pick.reduce((s, a) => s + a.unit * a.qtd, 0);
    const profit = Math.round(pick.reduce((s, a) => s + (resale * 0.95 - a.unit) * a.qtd, 0));
    out.push({ id: 'f' + id + ':' + now, kind: 'fung', itemId: id, nome: m.nome || '#' + id, icone: m.icone, price: pick[0].unit, cost, qty, listings: pick, resale, profit, roi: profit / cost,
      vwap: Math.round(vwap), perDay: Math.round(perDay * 10) / 10, tier: 'A', score: profit, how: `média de venda dos últimos 3 dias (${perDay.toFixed(1)} un/dia)`, conf: 'media', at: now, status: 'aberta' });
  }
  out.sort((a, b) => b.score - a.score);
  if (dry) return out;
  // deals that left the market since they were found: someone else bought them (or the seller pulled them);
  // the ones the lab bought are ours, not competition
  const ours = new Set(Object.values(db.trades).filter((t) => t.boughtAt).map((t) => t.listingId));
  for (const d of db.deals.list) {
    if (d.status === 'aberta' && now - d.at > 24 * 36e5) { d.status = 'expirou'; continue; }
    if (d.status !== 'aberta' || !live.has(d.itemId) || !live.get(d.itemId).size) continue;   // an empty read proves nothing
    const ids = d.kind === 'fung' ? d.listings.map((a) => a.id) : [d.id];
    if (ids.some((i) => ours.has(i))) { d.status = 'comprado'; d.goneAt = now; continue; }
    if (ids.every((i) => !live.get(d.itemId).has(i))) { d.status = 'sumiu'; d.goneAt = now; }
  }
  db.deals.list = out.concat(db.deals.list).slice(0, 300);
  db.deals.lastScan = { at: now, gear: Object.keys(p.gear || {}).length, fung: (p.fung || []).length, found: out.length };
  save('deals', db.deals);
  if ((p.fung || []).length) save('history', db.history);
  return out;
}

/* ---------- autopilot: the rules we used by hand, applied by the game tab on its own ----------
   Every ~75 min the game tab sends what it sees (my active listings, the sellable bag rows) and, in a second round, the
   live rivals of the items the plan needs. The server answers with a short action list; the game tab executes it through
   its request gate and reports back. Rules (2026-12-01 study):
   - my listing priced at or above the cheapest equal-or-better rival -> 0.97x that rival;
   - 48 h listed without selling -> -15%; a lab piece held 7 days -> break-even;
   - never below the floor: lab = cost / 0.95, my own items = max(30k, half the model value);
   - bag gear worth 150k+ net (or flagged "vender") -> listed at min(0.85x value, 0.97x cheapest rival);
   - placeholder listings (1 unit at 9,999,999) are cancelled once their 1-hour lock is over.
   Never touched: locked items (motivo / podeListar false), the MVP-coin hedge, anything flagged "manter", consumables.
   Off by default; "dry" only logs the plan. Buying is never automated. */
const autoCfg = () => ({ ...DEFAULT_SETTINGS.auto, ...(db.settings.auto || {}) });
const rkey = (id, ref, opcoes) => id + '|' + (ref || 0) + '|' + (opcoes || []).map((x) => String(x.texto || x).replace(' variável', '').trim()).sort().join('/');
const nice = (v) => Math.max(1000, Math.floor(v / 1000) * 1000 - 1);
const GEAR_C = new Set(['armas', 'armaduras', 'acessorios']);
function autoLog(entry) {
  db.autolog.unshift({ at: Date.now(), ...entry });
  db.autolog = db.autolog.slice(0, 300);
  save('autolog', db.autolog);
}
function autoWritesToday() {
  const d0 = new Date(); d0.setUTCHours(0, 0, 0, 0);
  return db.autolog.filter((e) => e.at >= d0.getTime() && e.kind === 'feito').reduce((s, e) => s + (e.writes || 0), 0);
}
/* Value of a piece, for floors and prices: the (evidence-capped) rune model, or the market's lowest price for plain items. */
function pieceValue(x) {
  const f = (x.opcoes || []).length || x.refino ? runes.fair({ itemId: x.itemId, refino: x.refino || 0, cartas: x.cartas || [], opcoes: x.opcoes || [] }) : null;
  const it = db.items[x.itemId + '|ZENY'] || {};
  return Math.round((f && f.value) || it.menorUnitarioMinor || 0);
}
/* Selling strategy for one of my listings (Piloto → Vender). Knobs: sellStart (price = that share of the value),
   sellDrop (cut per 24 h listed without selling), maxStep (largest single value-based cut), raise (lift clearly
   underpriced listings). Never above 0.97x the cheapest equal-or-better live rival. Value/age cuts: one per item per
   24 h; rival cuts any time. Raises only on evidence (2+ comparable sales or a live rival), never because of the floor.
   Floors: my own items = market minimum (bag listMin); autopilot buys = cost / 0.95.
   Returns { to, why, ck, up? } to act, { wait, to, why } when held back by the 24 h rule, or null when already right. */
function sellTarget(l, { c, t, now = Date.now(), cfg = autoCfg() }) {
  const k = (v) => Math.round(v / 1000) + 'k';
  const start = cfg.sellStart ?? 0.85, drop = cfg.sellDrop ?? 0.12, step = cfg.maxStep ?? 0.3;
  const age = now - (l.criadaEm || now), held = t ? now - (t.boughtAt || t.openedAt || now) : 0;
  const f = (l.opcoes || []).length || l.refino ? runes.fair({ itemId: l.itemId, refino: l.refino || 0, cartas: l.cartas || [], opcoes: l.opcoes || [] }) : null;
  const ref = pieceValue(l);
  if (!(ref > 0)) return null;
  let target = start * ref, why = `${Math.round(start * 100)}% do valor (${k(ref)})`;
  if (c != null && 0.97 * c < target) { target = 0.97 * c; why = `abaixo do rival igual ou melhor a ${k(c)}`; }
  if (drop > 0 && age > 24 * 36e5 && l.precoMinor * (1 - drop) < target) { target = l.precoMinor * (1 - drop); why = `${Math.floor(age / 864e5) || 1} dia(s) sem vender: -${Math.round(drop * 100)}%`; }
  if (t && held > 7 * 864e5) { target = Math.min(target, l.precoMinor * 0.7); why = '7 dias desde a compra: sair'; }
  /* Stale exit (2026-12-08, user: yes): an autopilot buy still unsold staleDays (5) after purchase stops guarding its
     break-even floor: it goes just under the cheapest equal-or-better copy, or keeps the daily cuts, down to staleFloor
     (30%) of its cost, to free the slot for a better piece. Never your own items (drops, pieces moved from main). */
  const stale = !!(t && !t.own && t.buyPrice > 0 && held > (cfg.staleDays ?? 5) * 864e5);
  if (stale && c != null && 0.97 * c < target) { target = 0.97 * c; why = `${Math.floor(held / 864e5)} dias sem vender: abaixo do rival a ${k(c)}, mesmo com prejuízo`; }
  else if (stale) why += ` · ${Math.floor(held / 864e5)} dias: piso abaixo do custo`;
  const floor = t && !t.own ? (stale ? Math.max(30000, Math.round(t.buyPrice * (cfg.staleFloor ?? 0.3))) : Math.ceil(t.buyPrice / 0.95 / 1000) * 1000)
    : Math.max(30000, bagCfg().listMin || 0);
  const solid = c != null || (f ? !f.modelOnly && (f.evidence?.sales || 0) >= 2 : true);
  const ck = rkey(l.itemId, l.refino, l.opcoes), last = db.cuts[ck];
  const recent = !!(last && now - last.at < 24 * 36e5);
  const byRival = c != null && l.precoMinor >= 0.97 * c;
  if (nice(target) > l.precoMinor) {
    if (cfg.raise === false || !(solid && l.precoMinor < 0.7 * nice(target))) return null;
    const r = { to: nice(target), ck, up: true, why: `abaixo do valor: subir (${f?.evidence?.sales || 0} vendas iguais${c != null ? ', rival a ' + k(c) : ''})` };
    return recent ? { ...r, wait: true, why: r.why + ' · espera 24 h desde o último ajuste' } : r;
  }
  let to = Math.max(floor, nice(target));
  if (to > nice(target)) why += ` (no piso de ${k(floor)})`;
  if (to >= l.precoMinor * 0.97 || l.precoMinor <= floor) return null;
  if (!byRival) {
    if (recent) return { wait: true, to, ck, why: why + ' · espera 24 h desde o último ajuste' };
    if (to < l.precoMinor * (1 - step)) { to = Math.max(floor, nice(l.precoMinor * (1 - step))); why += ` · passo máx. -${Math.round(step * 100)}%`; }
  }
  return { to, why, ck };
}
/* What the selling strategy would do to every listing right now, with optional knob overrides (no side effects).
   Rivals come from each item's last order book read, a stand-in for the live read the game tab makes. */
function sellPreview(over = {}) {
  const cfg = { ...autoCfg(), ...over }, now = Date.now();
  const hedgeIds = new Set((db.settings.hedge || []).map((h) => h.listingId).filter(Boolean));
  const tradeBy = new Map(Object.values(db.trades).filter((t) => t.newListingId).map((t) => [t.newListingId, t]));
  const mine = (over.acct === 'alt' ? Object.values(db.alt.listings) : liveListings()).filter((l) => l.status === 'ATIVA');
  const ownIds = new Set(mine.map((l) => l.id).concat(Object.values(db.trades).map((t) => t.listingId)));
  const rivalsOf = new Map();
  for (const d of Object.values(db.details)) { const a = rivalsOf.get(d.itemId) || []; for (const x of d.anuncios || []) if (!x.minha && (x.status || 'ATIVA') === 'ATIVA') a.push({ ...x, refino: x.refino ?? d.refino }); rivalsOf.set(d.itemId, a); }
  const rows = [];
  for (const l of mine) {
    if ((l.quantidade || 1) !== 1 || l.precoMinor === 9999999 || hedgeIds.has(l.id) || !GEAR_C.has(l.categoria || 'armas')) continue;
    const base = { id: l.id, itemId: l.itemId, nome: l.nome, icone: l.icone, refino: l.refino || 0, opcoes: l.opcoes || [], from: l.precoMinor, criadaEm: l.criadaEm, key: rkey(l.itemId, l.refino, l.opcoes) };
    if (db.flags[base.key] === 'manter') { rows.push({ ...base, state: 'manter' }); continue; }
    const L = rivalsOf.get(l.itemId);
    const r0 = L ? L.filter((a) => !ownIds.has(a.id) && (a.qtd || 1) === 1 && (a.refino || 0) >= (l.refino || 0) && (!hasCardIn(l.cartas) || hasCardIn(a.cartas)) && atLeast(a.opcoes, l.opcoes)).map((a) => a.precoMinor) : [];
    const c = r0.length ? Math.min(...r0) : null, t = tradeBy.get(l.id);
    const r = sellTarget(l, { c, t, now, cfg });
    rows.push({ ...base, lab: !!t, rival: c, value: pieceValue(l), state: !r ? 'ok' : r.wait ? 'espera' : r.up ? 'subir' : 'baixar', to: r?.to ?? null, why: r?.why || '' });
  }
  return rows;
}
/* Price estimator (Avaliar page): any item + refine + runes -> estimated value, range, how it was reached, suggested
   listing prices and the closest real sales / asks of the same item. Read-only. */
function estimate(p) {
  const itemId = Number(p.itemId), refino = Math.max(0, Math.min(20, Number(p.refino) || 0));
  const opcoes = (p.opcoes || []).filter((o) => o && o.texto).slice(0, 6).map((o) => ({ texto: String(o.texto).slice(0, 60) }));
  const it = db.items[itemId + '|ZENY'] || null;
  if (!it) return { error: 'item desconhecido' };
  const f = opcoes.length || refino ? runes.fair({ itemId, refino, cartas: [], opcoes }) : null;
  const value = Math.round((f && f.value) || it.menorUnitarioMinor || 0);
  const k = (v) => Math.round(v / 1000) + 'k';
  const how = !f ? 'menor preço do mercado (item sem runas)'
    : f.rarity?.applied ? `runa rara: modelo ×${f.rarity.mult.toFixed(2).replace('.', ',')} (ninguém vendeu este item com runas assim)${f.rarity.topRef ? `, e rolagens top 1% do slot venderam por ~${k(f.rarity.topRef)}` : ''}`
    : f.byComps ? `${f.byComps.sales} venda(s) deste item com runas iguais ou melhores`
    : f.bySubstitute ? `limitado por ${f.bySubstitute.nome || 'outro item'} com runas iguais ou melhores mais barato`
    : f.capped ? 'limitado pelo anúncio mais barato do item'
    : f.bySales ? 'limitado pelas vendas reais do item'
    : f.evidence && f.evidence.sales ? `modelo de runas do slot, confirmado por ${f.evidence.sales} venda(s) deste item com runas iguais ou melhores`
    : 'modelo de runas do slot (sem vendas iguais)';
  // closest real copies: same item, ranked by how much of our runes they cover (1 = all, at least as strong)
  const mine = runeSum(opcoes), keys = Object.keys(mine), raw = runes.compsRaw(itemId);
  const cover = (o) => { if (!keys.length) return (o || []).length ? 0.5 : 1; const t = runeSum(o); return keys.reduce((a, s) => a + Math.min(1, (t[s] || 0) / mine[s]), 0) / keys.length; };
  const rows = [...raw.sales.map((c) => ({ ...c, kind: 'venda' })), ...raw.asks.map((c) => ({ ...c, kind: 'anúncio' }))]
    .map((c) => ({ ...c, cover: cover(c.opcoes), better: atLeast(c.opcoes, opcoes) && (c.refino || 0) >= refino, extra: Math.max(0, (c.opcoes || []).length - opcoes.length) }))
    .filter((c) => c.cover >= 0.5)
    .sort((a, b) => b.better - a.better || b.cover - a.cover || a.extra - b.extra || (b.at || 0) - (a.at || 0))
    .slice(0, 12)
    .map(({ unit, refino: r, opcoes: o, at, src, kind, cover: cv, better }) => ({ unit: Math.round(unit), refino: r || 0, opcoes: (o || []).map((x) => ({ texto: x.texto || String(x), raridade: x.raridade })), at, src, kind, cover: Math.round(cv * 100), better }));
  const auto = autoCfg(), minL = Math.max(30000, bagCfg().listMin || 0);
  const hz = runes.baseHazard(itemId);
  return {
    item: { itemId, nome: it.nome, icone: it.icone, tipo: it.tipo, categoria: it.categoria, menor: it.menorUnitarioMinor ?? null, media7: it.media7DiasMinor ?? null, vendas7: it.vendas7Dias ?? 0, anuncios: it.anuncios ?? 0 },
    refino, opcoes, value, low: f ? Math.round(f.low) : null, high: f ? Math.round(f.high) : null,
    confidence: f ? f.confidence : it.vendas7Dias >= 5 ? 'média' : 'baixa', how, modelOnly: !!(f && f.modelOnly), evidence: f?.evidence || null,
    parts: (f?.parts || []).map((x) => ({ stat: x.stat, value: x.value, pct: x.pct })),
    prices: { rapido: nice(value * (auto.sellStart ?? 0.85)), equilibrado: nice(value * 0.95), liquido: Math.round(nice(value * (auto.sellStart ?? 0.85)) * 0.95), belowMin: value < minL, min: minL },
    npc: db.npc[itemId] ? db.npc[itemId].price : null, salesPerDay: hz ? Math.round(hz.perDay * 10) / 10 : null,
    rarity: f?.rarity || null,
    comps: rows, note: value < minL ? `vale menos que o seu mínimo de ${k(minL)}: o piloto mandaria para o NPC` : null,
  };
}
const rivalSeen = new Map();
let lastPlan = (() => { try { return JSON.parse(fs.readFileSync(path.join(DATA, 'lastplan.json'), 'utf8')); } catch { return []; } })();             // the last action list handed to the game tab (a report only carries name + price)   // itemId -> when its live rivals were last read (fast mode rotates through all my listings)
let lastPlanAlt = (() => { try { return JSON.parse(fs.readFileSync(path.join(DATA, 'lastplan-alt.json'), 'utf8')); } catch { return []; } })();
function autoPlan(p) {
  const cfg = autoCfg();
  if (!cfg.on) return { on: false };
  const role = roleOf(p.acct, Array.isArray(p.mine) ? p.mine.map((l) => l.id) : null);
  if (role === 'off') return { on: false, role, why: 'conta 2 desligada (Piloto › Conta 2) ou personagem desconhecido' };
  if (role === 'alt') return altPlan(p, cfg);
  const now = Date.now();
  const M = multiCfg(), multiOn = M.on && !!M.altId;
  const isMainT = (t) => acctOfT(t) === 'main';
  const hedgeIds = new Set((db.settings.hedge || []).map((h) => h.listingId).filter(Boolean));
  const tradeBy = new Map(Object.values(db.trades).filter((t) => t.newListingId && isMainT(t)).map((t) => [t.newListingId, t]));
  const mine = (p.mine || []).filter((l) => l.status === undefined || l.status === 'ATIVA');
  const isNudge = (l) => (l.quantidade || 1) === 1 && l.precoMinor === 9999999;
  // value of a piece, for floors and bag prices: the (capped) rune model, the market base price for plain items
  const valueOf = (x) => {
    const f = (x.opcoes || []).length || x.refino ? runes.fair({ itemId: x.itemId, refino: x.refino || 0, cartas: x.cartas || [], opcoes: x.opcoes || [] }) : null;
    const it = db.items[x.itemId + '|ZENY'] || {};
    return Math.round((f && f.value) || it.menorUnitarioMinor || 0);
  };
  // bag candidates (gear only; never locked, never "manter"/"npc")
  const bag = (p.bag || []).filter((b) => b.podeListar === true && !b.motivo && GEAR_C.has(b.categoria) && (b.quantidade || 1) === 1);
  const items = bag.map((b) => ({ key: rkey(b.itemId, b.refino, b.opcoes), itemId: b.itemId, refino: b.refino || 0, cartas: b.cartas || [], opcoes: b.opcoes || [], quantidade: 1, categoria: b.categoria, posicao: b.posicao }));
  const base = {}; for (const x of items) { const it = db.items[x.itemId + '|ZENY']; if (it) base[x.itemId] = { precoBaseZeny: it.menorUnitarioMinor, estoque: it.anuncios }; }
  const verdicts = bagVerdicts({ items, base });
  const listedKeys = new Set(mine.filter((l) => now - (l.criadaEm || 0) < 30 * 60000).map((l) => rkey(l.itemId, l.refino, l.opcoes)));
  // the autopilot's own purchases waiting in the bag are listed by 'listbuy' at their target, never as plain bag items
  // (2026-12-03: a Disfarce bought at 500k was listed here at 425k). Runes compared by their numbers only, since the
  // inventory and the market word some runes differently.
  const numKey = (id, o) => id + '#' + (o || []).map((x) => String(x.texto || x).replace(/[^0-9+%-]/g, '')).sort().join('|');
  /* Main keeps its cheaper pieces while it has room (2026-12-07, user: "if we have the spot ... let's just try to make
     a quick buck on it"): sub-mainMin pieces only go to conta 2 once main is down to mainKeepFree free slots. */
  const mainFree = 50 - mine.length, roomy = !multiOn || mainFree > (M.mainKeepFree ?? 15);
  if (multiOn && roomy && !cfg.dry) {
    // own pieces asked to go to conta 2 that are still in main's bag: cancel the request, main lists them itself
    const inMainBag = new Map(); for (const b of p.bag || []) { const k = numKeyOf(b.itemId, b.refino, b.opcoes); inMainBag.set(k, (inMainBag.get(k) || 0) + 1); }
    let cancelled = false;
    for (const t of Object.values(db.trades)) {
      if (!(t.own && t.status === 'comprado' && t.transfer && t.transfer.state === 'pedido' && isMainT(t))) continue;
      const k = numKeyOf(t.itemId, t.refino, t.opcoes); if (!inMainBag.get(k)) continue;
      inMainBag.set(k, inMainBag.get(k) - 1); delete db.trades[t.id]; cancelled = true;
    }
    if (cancelled) save('trades', db.trades);
  }
  const pending = new Map();
  for (const t of Object.values(db.trades)) if (t.status === 'comprado' && isMainT(t)) { const k = numKey(t.itemId, t.opcoes); pending.set(k, (pending.get(k) || 0) + 1); }
  for (const e of Object.values(db.relist)) if (acctOfT(e) === 'main') { const k = numKey(e.itemId, e.opcoes); pending.set(k, (pending.get(k) || 0) + 1); }
  const isPending = (x) => { const k = numKey(x.itemId, x.opcoes), n = pending.get(k) || 0; if (!n) return false; pending.set(k, n - 1); return true; };
  const nameOf = (id) => (db.items[id + '|ZENY'] || {}).nome || '#' + id;
  const flagged = new Map();          // key -> { nome, why } for the bag pieces marked "vender"
  for (const b of p.bag || []) {
    const k = rkey(b.itemId, b.refino, b.opcoes); if (db.flags[k] !== 'vender') continue;
    const why = b.podeListar !== true || b.motivo ? 'travado no jogo' + (b.motivo ? ': ' + b.motivo : '') + ' (o piloto nunca vende itens travados)'
      : !GEAR_C.has(b.categoria) || (b.quantidade || 1) !== 1 ? 'não é equipamento avulso' : 'na fila para anunciar';
    flagged.set(k, { key: k, nome: nameOf(b.itemId), refino: b.refino || 0, opcoes: b.opcoes || [], why });
  }
  const sellable = items.map((x, i) => ({ ...x, vd: verdicts[i], flag: db.flags[x.key] || null }))
    .filter((x) => { if (!isPending(x)) return true; if (flagged.has(x.key)) flagged.get(x.key).why = 'esperando reanúncio de ajuste'; return false; })
    .filter((x) => x.flag !== 'manter' && x.flag !== 'npc' && x.flag !== 'conta2' && !listedKeys.has(x.key) && (x.flag === 'vender' || (x.vd.v === 'mercado' && x.vd.net >= cfg.minNet)))
    .sort((a, b) => (b.flag === 'vender') - (a.flag === 'vender') || b.vd.net - a.vd.net);
  // my listings that the rules may touch (oldest first); lab positions use their own floor
  const own = mine.filter((l) => !isNudge(l) && !hedgeIds.has(l.id) && (l.quantidade || 1) === 1 && GEAR_C.has(l.categoria || 'armas') && db.flags[rkey(l.itemId, l.refino, l.opcoes)] !== 'manter')
    .sort((a, b) => (a.criadaEm || 0) - (b.criadaEm || 0));
  // round 1: which items' live rivals are needed (at most 8 reads)
  if (!p.rivals) {
    const need = [];
    const ownNeed = cfg.fast ? [...own].sort((a, b) => (rivalSeen.get(a.itemId) || 0) - (rivalSeen.get(b.itemId) || 0)) : own.filter((l) => now - (l.criadaEm || now) > 20 * 36e5);
    for (const x of sellable.slice(0, cfg.maxList || 4)) if (!need.includes(x.itemId)) need.push(x.itemId);
    for (const l of ownNeed) if (!need.includes(l.itemId)) need.push(l.itemId);
    db.flaggedBag = [...flagged.values()];
    return { on: true, dry: !!cfg.dry, needRivals: need.slice(0, 8) };
  }
  for (const id of Object.keys(p.rivals)) rivalSeen.set(Number(id), now);
  // conta 2's listings are ours too: never undercut them as if they were a rival
  const ownIds = new Set(mine.map((l) => l.id).concat(Object.values(db.trades).map((t) => t.listingId), Object.keys(db.alt.listings)));
  /* The game takes at most 100 new listings per account in 24 h (every reprice is a new listing). Pieces already bought
     come first; reprices, bag listings and new buys only use what is left above a small reserve. (2026-12-04: 4 bought
     pieces sat unlisted for hours with "HTTP 409 limite-de-listagens" while the autopilot kept buying.) */
  const lb = listBudget('main');
  const isAsked = (t) => t.transfer && t.transfer.state === 'pedido';
  const relistMain = Object.values(db.relist).filter((e) => acctOfT(e) === 'main' && (e.tries || 0) < 12);
  const waitingMain = Object.values(db.trades).filter((t) => (t.auto || t.prevListingId) && isMainT(t) && t.status === 'comprado' && !isAsked(t));
  let room = lb.left - relistMain.length - waitingMain.length;
  const spare = () => room > M.reserve;
  const cheapestFor = (x) => {
    const L = p.rivals[x.itemId]; if (!L) return undefined;   // not read this cycle
    const r = L.filter((a) => !ownIds.has(a.id) && (a.qtd || 1) === 1 && (a.refino || 0) >= (x.refino || 0) && (!hasCardIn(x.cartas) || hasCardIn(a.cartas)) && atLeast(a.opcoes, x.opcoes)).map((a) => a.precoMinor);
    return r.length ? Math.min(...r) : null;
  };
  const actions = [];
  // placeholders whose lock is over
  for (const l of mine) if (isNudge(l) && (l.travadaAte || 0) < now - 60000) actions.push({ type: 'pull', listingId: l.id, itemId: l.itemId, nome: l.nome, why: 'anúncio provisório (destravado)' });
  // my own pieces parked at the minimum price but worth clearly less (< 95% of it): they would hold a slot forever.
  // Pull them and mark them "npc" (the NPC sell window then pre-selects them; selling there stays a click of yours).
  // Never autopilot buys (they keep their break-even floor), never pieces marked "vender"/"manter", never locked ones.
  // (2026-12-04, user: "Pull and sell to NPC")
  const pulled = new Set();
  {
    const minL = Math.max(30000, bagCfg().listMin || 0);
    let n = 0, flagsTouched = false;
    for (const l of own) {
      if (n >= 6) break;
      const key = rkey(l.itemId, l.refino, l.opcoes);
      if (tradeBy.get(l.id) || db.flags[key] === 'vender' || (l.travadaAte || 0) > now || l.precoMinor > minL * 1.07) continue;
      const val = pieceValue(l);
      if (!(val > 0) || val >= minL * 0.95) continue;
      actions.push({ type: 'pull', listingId: l.id, itemId: l.itemId, nome: l.nome, from: l.precoMinor, collect: true, why: `vale ~${Math.round(val / 1000)}k, abaixo do seu mínimo de ${Math.round(minL / 1000)}k: retirar para o NPC` });
      pulled.add(l.id); n++;
      if (!cfg.dry) { db.flags[key] = 'npc'; flagsTouched = true; }
    }
    if (flagsTouched) save('flags', db.flags);
  }
  /* Conta 2 sells the cheaper pieces slowly; main keeps its slots for the 2M+ ones (2026-12-04, user: "transfer the
     current items on sell to the 2nd account ... buy better items on my main"). Listings under mainMin are pulled a few
     per cycle (a pull costs no new listing) and asked to be traded over; your own pieces keep your minimum price there.
     Bag pieces you tag "conta 2" in the Mochila are asked the same way. Locked pieces are never touched. */
  if (multiOn && db.alt.seenAt && !cfg.dry) {
    let n = 0, touched = false;
    // a move whose result never came back (tab closed mid-cycle): forget it after 1 h, the listing is read again
    for (const t of Object.values(db.trades)) if (t.own && t.status === 'movendo' && now - t.openedAt > 36e5) { delete db.trades[t.id]; touched = true; }
    // listings already pulled for the move (a stale listing read must not pull or record them twice)
    const moving = new Set(Object.values(db.trades).flatMap((t) => t.status === 'movendo' ? [t.newListingId] : t.prevListingId ? [t.prevListingId] : []));
    const needFree = Math.max(0, (M.mainKeepFree ?? 15) - mainFree);   // 0 while main has room: keep them here
    for (const l of own) {
      if (n >= Math.min(6, needFree)) break;
      if (pulled.has(l.id) || moving.has(l.id) || (l.travadaAte || 0) > now || l.precoMinor >= M.mainMin) continue;
      let t = tradeBy.get(l.id);
      if (!t) {
        const id = 'o' + now.toString(36) + Math.random().toString(36).slice(2, 6);
        t = db.trades[id] = { id, own: true, auto: true, kind: 'gear', itemId: l.itemId, nome: l.nome, icone: l.icone, refino: l.refino || 0, opcoes: l.opcoes || [], cartas: l.cartas || [],
          buyPrice: 0, targetPrice: l.precoMinor, fair: l.precoMinor, qty: 1, status: 'movendo', openedAt: now, boughtAt: now, newListingId: l.id, log: [], note: 'Seu item: indo para a conta 2' };
        touched = true;
      }
      actions.push({ type: 'pull', listingId: l.id, itemId: l.itemId, nome: l.nome, from: l.precoMinor, collect: true, tradeId: t.id, move: true, why: `abaixo de ${kz(M.mainMin)}: vai para a conta 2` });
      pulled.add(l.id); n++;
    }
    // bag pieces tagged "conta 2" (unlocked gear, one per record)
    const have = new Map();
    for (const t of Object.values(db.trades)) if (t.transfer && t.transfer.state === 'pedido' && isMainT(t)) { const k = numKeyOf(t.itemId, t.refino, t.opcoes); have.set(k, (have.get(k) || 0) + 1); }
    for (const x of items) {
      if (db.flags[x.key] !== 'conta2') continue;
      const k = numKeyOf(x.itemId, x.refino, x.opcoes); if (have.get(k)) { have.set(k, have.get(k) - 1); continue; }
      const id = 'o' + now.toString(36) + Math.random().toString(36).slice(2, 6), nome = nameOf(x.itemId), val = pieceValue(x);
      db.trades[id] = { id, own: true, auto: true, kind: 'gear', itemId: x.itemId, nome, refino: x.refino || 0, opcoes: x.opcoes || [], cartas: x.cartas || [], buyPrice: 0,
        targetPrice: Math.max(bagCfg().listMin || 0, nice((val || 0) * (cfg.sellStart ?? 0.85))), fair: val, qty: 1, status: 'comprado', openedAt: now, boughtAt: now, log: [],
        transfer: { state: 'pedido', at: now }, note: 'Marcado "conta 2" na mochila' };
      pushAlert('main', 'transferir', `📦 Mande para a conta 2: ${nome}${x.refino ? ' +' + x.refino : ''} (${(x.opcoes || []).map((o) => o.texto || o).join(', ') || 'sem runas'})`, 'tr|' + id);
      touched = true;
    }
    if (touched) save('trades', db.trades);
  }
  // reprices
  let reprices = 0, cutsTouched = false;
  // while an earlier reprice is still waiting to be relisted, change no more prices (each change takes the item off sale for a moment)
  const relistWait = Object.values(db.relist).some((e) => acctOfT(e) === 'main' && (e.tries || 0) < 12);
  for (const l of own) {
    if (reprices >= cfg.maxReprice || relistWait || !spare()) break;
    if ((l.travadaAte || 0) > now || pulled.has(l.id)) continue;
    const t = tradeBy.get(l.id), c = cheapestFor(l);
    const age = now - (l.criadaEm || now), held = t ? now - (t.boughtAt || t.openedAt || now) : 0;
    // your own gear never drops under the market minimum you set (bag listMin); autopilot buys keep their break-even floor
    const floor = t && !t.own ? Math.ceil(t.buyPrice / 0.95 / 1000) * 1000 : Math.max(30000, bagCfg().listMin || 0, Math.round(valueOf(l) * 0.5));
    let to = null, why = '';
    if (cfg.fast) {
      if (c === undefined && !(age > 24 * 36e5)) continue;          // rivals not read this cycle: wait, unless it is stale
      const r = sellTarget(l, { c, t, now, cfg });
      if (!r || r.wait) continue;
      if (!cfg.dry) { db.cuts[r.ck] = { at: now, from: l.precoMinor, to: r.to }; cutsTouched = true; }
      actions.push({ type: 'reprice', listingId: l.id, itemId: l.itemId, nome: l.nome, refino: l.refino || 0, opcoes: l.opcoes || [], cartas: l.cartas || [], from: l.precoMinor, to: r.to, tradeId: t ? t.id : null, why: r.why });
      reprices++; room--;
      continue;
    }
    if (t && held > 7 * 864e5) { to = Math.max(floor, nice(l.precoMinor * 0.7)); why = '7 dias desde a compra: ponto de equilíbrio'; }
    else if (c != null && c !== undefined && l.precoMinor >= c) { to = nice(c * 0.97); why = `rival igual ou melhor a ${c}`; }
    else if (age > 48 * 36e5) { to = nice(l.precoMinor * 0.85); why = '48 h sem vender: -15%'; }
    if (to == null || to >= l.precoMinor) continue;
    if (to < floor) { if (l.precoMinor <= floor) continue; to = floor; why += ' (no piso)'; }
    actions.push({ type: 'reprice', listingId: l.id, itemId: l.itemId, nome: l.nome, refino: l.refino || 0, opcoes: l.opcoes || [], cartas: l.cartas || [], from: l.precoMinor, to, tradeId: t ? t.id : null, why });
    reprices++; room--;
  }
  // new listings from the bag, within the free slots (cancelled+relisted ones keep their slot)
  const pulls = actions.filter((a) => a.type === 'pull').length;
  let free = 50 - mine.length + pulls - cfg.keepFree, lists = 0;
  for (const x of sellable) {
    const F = flagged.get(x.key);
    if (lists >= cfg.maxList || free <= 0 || !spare()) { if (F) F.why = free <= 0 ? 'sem vaga livre no mercado (50 anúncios)' : !spare() ? `limite do jogo: ${lb.used}/${lb.limit} anúncios novos em 24 h` : 'limite de anúncios por ciclo: próximo ciclo'; continue; }
    const c = cheapestFor(x);
    if (c === undefined) { if (F) F.why = 'lendo o mercado: próximo ciclo'; continue; }   // rivals not read: next cycle
    const minL = Math.max(30000, bagCfg().listMin || 0);
    // same value the repricer uses (sales-backed rune model), so a piece is not listed at a price the next cycle calls
    // 5x its worth (2026-12-04: Harpas listed at 425k "worth 475k" from asks, repriced as worth 51-90k). Pieces worth
    // less than the minimum price would only sit at the floor: list them only when marked "vender".
    const val = pieceValue(x) || x.vd.unit;
    if (x.flag !== 'vender' && val < minL) { continue; }
    let price = Math.max(minL, nice(Math.min(0.85 * val, c != null ? 0.97 * c : Infinity)));
    const floor = Math.max(30000, Math.round(x.vd.unit * 0.5));
    if (price < floor && x.flag !== 'vender') continue;
    if (F) F.why = 'anunciando a ' + Math.round(price / 1000) + 'k';
    actions.push({ type: 'list', itemId: x.itemId, nome: (db.items[x.itemId + '|ZENY'] || {}).nome || '#' + x.itemId, refino: x.refino, opcoes: x.opcoes, cartas: x.cartas, key: x.key, to: price, why: x.flag === 'vender' ? 'marcado "vender"' : `vale ~${x.vd.net} líquido` });
    lists++; free--; room--;
  }
  // stackables the autopilot bought to resell: 48 h without selling -> -10% a unit (never under cost / 0.95)
  for (const l of mine) {
    const t = tradeBy.get(l.id);
    if (!t || t.kind !== 'fung' || reprices >= cfg.maxReprice || !spare() || (l.travadaAte || 0) > now || now - (l.criadaEm || now) < 48 * 36e5) continue;
    const q = l.quantidade || 1, unit = l.precoMinor / q, floor = Math.ceil(t.buyPrice / q / 0.95);
    const to = Math.max(floor, nice(unit * 0.9));
    if (to >= unit) continue;
    actions.push({ type: 'reprice', listingId: l.id, itemId: l.itemId, nome: l.nome, refino: 0, opcoes: [], cartas: [], qty: q, from: Math.round(unit), to, tradeId: t.id, why: '48 h sem vender: -10%' });
    reprices++; room--;
  }
  // pieces the autopilot bought but could not list yet
  // a reprice cancels the listing and relists it; when the item had not reached the market's inventory yet, it is
  // off sale. Retry it every cycle (the game tab collects the mail first) until it is back, up to 8 tries.
  // (only as many as the 24 h limit still allows: past it every try is a 409 and the piece waits, or goes to conta 2)
  let lbLeft = Math.max(0, lb.left);
  for (const e of relistMain) if (now - (e.lastTry || 0) > 2 * 60000 && lbLeft > 0) {
    actions.push({ type: 'listbuy', tradeId: 'relist:' + e.k, tries: Math.min(1, e.tries || 0), kind: 'gear', itemId: e.itemId, nome: e.nome, refino: e.refino || 0, opcoes: e.opcoes || [], qty: 1, to: e.to, why: 'relistar depois do ajuste de preço' }); lbLeft--; }
  const stuck = [];
  for (const t of waitingMain) {
    // main sells only pieces worth mainMin or more: a cheaper bought piece goes to conta 2, not to main's market
    // (2026-12-04, user: "if we bought them, they're supposed to go to the second account")
    if (multiOn && !roomy && t.kind === 'gear' && (t.targetPrice || 0) < M.mainMin) { stuck.push(t); continue; }
    if (lbLeft <= 0) { stuck.push(t); continue; }
    if ((t.listTries || 0) >= 3 && now - (t.listTriedAt || 0) < 3 * 36e5) continue;
    actions.push({ type: 'listbuy', tradeId: t.id, tries: t.listTries || 0, kind: t.kind, itemId: t.itemId, nome: t.nome, refino: t.refino || 0, opcoes: t.opcoes || [], qty: t.qty || 1, to: t.targetPrice, why: 'comprado antes, ainda sem anúncio' }); lbLeft--;
  }
  // pieces main cannot list (limit reached) -> ask for a trade to conta 2 (gear only; the game tab shows the list)
  if (multiOn && !cfg.dry) {
    let asked = 0;
    for (const t of stuck) if (t.kind === 'gear') {
      t.transfer = { state: 'pedido', at: now }; t.note = (t.targetPrice || 0) < M.mainMin ? `Piloto: revenda abaixo de ${kz(M.mainMin)}: é da conta 2, troque no jogo` : 'Piloto: limite de 100 anúncios/24 h na conta principal: troque para a conta 2';
      pushAlert('main', 'transferir', `📦 Mande para a conta 2: ${t.nome}${t.refino ? ' +' + t.refino : ''} (${(t.opcoes || []).map((o) => o.texto || o).join(', ')})`, 'tr|' + t.id); asked++;
    }
    // still not traded after 12 h: remind (once per 12 h)
    for (const t of Object.values(db.trades)) if (isAsked(t) && isMainT(t) && now - t.transfer.at > 12 * 36e5)
      pushAlert('main', 'transferir', `📦 Ainda esperando a troca para a conta 2: ${t.nome}${t.refino ? ' +' + t.refino : ''}`, 'tr|' + t.id + '|' + Math.floor(now / (12 * 36e5)));
    if (asked) save('trades', db.trades);
  }
  // buys: fresh scanner deals (found in the last 30 min), inside the lab limits and the daily caps
  if (cfg.autoBuy) {
    const lab = { ...DEFAULT_SETTINGS.lab, ...(db.settings.lab || {}) };
    const d0 = new Date(); d0.setUTCHours(0, 0, 0, 0);
    const T = Object.values(db.trades), openT = T.filter((t) => !['vendido', 'cancelado', 'falhou'].includes(t.status));
    let used = openT.reduce((a, t) => a + (t.buyPrice || 0), 0), positions = openT.length;
    const todays = T.filter((t) => t.auto && isMainT(t) && !t.transfer && t.openedAt >= d0.getTime() && t.status !== 'falhou');
    let buys = todays.length, spent = todays.reduce((a, t) => a + (t.buyPrice || 0), 0);
    const fresh = db.deals.list.filter((d) => d.status === 'aberta' && now - d.at < 30 * 60000).sort((a, b) => b.score - a.score);
    // main buys only pieces that resell for mainMin or more, always: cheaper deals are conta 2's, even when conta 2 is
    // away (2026-12-04: a "conta 2 offline for 2 h -> main buys everything" fallback bought 12 pieces of 0.4-1.7M)
    const bandMin = multiOn ? M.mainMin : 0;
    /* Only buy what can go on sale: pieces bought and not on the market yet (waiting) may be at most the free market
       slots, or maxWaiting (2) when the slots are full. (2026-12-04, user: "we can have a couple items waiting, but we
       can't keep buying indefinitely") */
    const slotsMain = 50 - mine.length - (cfg.keepFree ?? 2);
    let waitN = waitingMain.length;
    const canWait = () => waitN < Math.max(cfg.maxWaiting ?? 2, slotsMain);
    for (const d of fresh) {
      if (buys >= cfg.maxBuysDay || free <= 0 || positions >= lab.maxPositions || !spare() || !canWait()) break;
      if ((d.kind === 'gear' ? d.resale || 0 : (d.resale || 0) * (d.qty || 1)) < bandMin) continue;   // stacks too
      const cost = d.kind === 'fung' ? d.cost : d.price;
      if (!(cost > 0) || cost > lab.maxPerItem || used + cost > lab.budget || spent + cost > cfg.maxSpendDay) continue;
      if (T.some((t) => t.listingId === d.id)) continue;
      if (d.kind === 'gear') {
        if (buyRisk(d, T, cfg)) continue;
        if (!(d.opcoes || []).some((o) => DEAL.topStat.test(String(o.texto || o)))) continue;   // the lab's winners: top stats only
        if (d.criadaEm && now - d.criadaEm > 24 * 36e5) continue;
        if (d.roi < (d.tier === 'A' ? (cfg.buyMinRoi ?? 0.9) + 0.1 : (cfg.buyMinRoi ?? 0.9))) continue;   // margin knob (Piloto → Comprar)
      } else if (!(d.roi >= 0.06) || !(d.listings || []).every((a) => (a.of || a.qtd) === 1)) continue;   // stacks: only whole 1-unit listings (the partial-buy format is unverified)
      const id = 't' + now.toString(36) + Math.random().toString(36).slice(2, 6), qty = d.kind === 'fung' ? d.qty : 1;
      if (!cfg.dry) db.trades[id] = { id, listingId: d.kind === 'fung' ? d.listings[0].id : d.id, itemId: d.itemId, nome: d.nome, icone: d.icone, refino: d.refino || 0, opcoes: d.opcoes || [], cartas: d.cartas || [],
        buyPrice: cost, targetPrice: d.resale, qty, kind: d.kind, fair: d.fair || d.resale, status: 'comprando', openedAt: now, auto: true, log: [] };
      actions.push({ type: 'buy', tradeId: cfg.dry ? null : id, kind: d.kind, itemId: d.itemId, nome: d.nome, refino: d.refino || 0, opcoes: d.opcoes || [], cartas: d.cartas || [],
        listings: d.kind === 'fung' ? d.listings.map((a) => ({ id: a.id, unit: a.unit, qtd: a.qtd })) : [{ id: d.id, unit: d.price, qtd: 1 }], qty, from: cost, to: d.resale,
        why: d.kind === 'fung' ? `${qty} un. 10%+ abaixo da média de 3 dias` : `oferta ${d.tier}: lucro ~${d.profit}` });
      if (!cfg.dry) d.status = 'comprando';
      buys++; spent += cost; used += cost; positions++; free--; room--; waitN++;
    }
    if (!cfg.dry && actions.some((a) => a.type === 'buy')) { save('trades', db.trades); save('deals', db.deals); }
  }
  if (cutsTouched) save('cuts', db.cuts);
  db.flaggedBag = [...flagged.values()];
  const writesLeft = cfg.maxDay - autoWritesToday();
  const plan = actions.slice(0, Math.max(0, writesLeft));
  lastPlan = plan; save('lastplan', plan);
  autoLog({ kind: cfg.dry ? 'simulado' : 'plano', actions: plan.map(({ type, nome, from, to, why }) => ({ type, nome, from, to, why })) });
  return { on: true, dry: !!cfg.dry, role: 'main', actions: plan, budget: lb, soonMin: !cfg.dry && (relistMain.length || plan.some((a) => a.type === 'reprice')) ? 3 : 0 };
}
function autoReport(p) {
  const res = p.results || []; let listbuyTouched = false, relistTouched = false;
  const M = multiCfg(), acct = p.acct != null && M.altId && String(p.acct) === M.altId ? 'alt' : 'main';
  const planOf = acct === 'alt' ? lastPlanAlt : lastPlan;
  // every new listing counts against the account's 24 h limit until the history shows it; a 409 means none left
  const C = ((db.lim.created ||= {})[acct] ||= {});
  for (const r of res) if (r.ok && r.newListingId) C[typeof r.newListingId === 'string' && r.newListingId !== 'ok' ? r.newListingId : 'x' + Date.now() + Math.random()] = Date.now();
  if (res.some((r) => /limite-de-listagens/.test(r.error || ''))) (db.lim.hit ||= {})[acct] = Date.now();
  save('lim', db.lim);
  const moved = [];
  for (const r of res) if (r.type === 'pull' && r.tradeId && db.trades[r.tradeId]) {
    const t = db.trades[r.tradeId];
    if (r.ok) { Object.assign(t, { status: 'comprado', prevListingId: t.newListingId || null, newListingId: null, transfer: { state: 'pedido', at: Date.now() }, note: 'Retirado da principal: troque para a conta 2' }); delete t.listTries; delete t.listTriedAt; moved.push(t); }
    else if (t.own && t.status === 'movendo') delete db.trades[r.tradeId];
    listbuyTouched = true;
  }
  if (moved.length) pushAlert('main', 'transferir', `📦 Retirei ${moved.length} do mercado para a conta 2: ${moved.map((t) => t.nome + (t.refino ? ' +' + t.refino : '')).join(', ')}. Troque no jogo (estão na mochila, com a etiqueta "conta 2").`, 'mv|' + moved.map((t) => t.id).join(','));
  for (const r of res) if (r.type === 'buy' && r.ok && r.tradeId && db.trades[r.tradeId]) {
    const t = db.trades[r.tradeId];
    pushAlert(acct, 'compra', `🛒 Comprei${acct === 'alt' ? ' (conta 2)' : ''}: ${t.nome}${t.refino ? ' +' + t.refino : ''} por ${kz(t.buyPrice)} · revenda ~${kz(t.targetPrice)}`, 'compra|' + t.id);
  }
  for (const r of res) {
    // a reprice whose relist failed: the item is off sale -> queue it for relisting
    if (r.type === 'reprice' && !r.ok && /não apareceu/.test(r.error || '')) {
      const a = planOf.find((x) => x.type === 'reprice' && x.nome === r.nome && x.to === r.to);
      if (a) { const k = rkey(a.itemId, a.refino, a.opcoes) + '#' + a.listingId; db.relist[k] = { k, acct, itemId: a.itemId, nome: a.nome, refino: a.refino || 0, opcoes: a.opcoes || [], cartas: a.cartas || [], to: a.to, from: a.from, tradeId: a.tradeId || null, tries: 0, at: Date.now() }; relistTouched = true; }
    }
    if (r.type === 'listbuy' && String(r.tradeId || '').startsWith('relist:')) {
      const e = db.relist[r.tradeId.slice(7)]; if (!e) continue;
      if (r.ok && r.newListingId) { if (e.tradeId && db.trades[e.tradeId]) Object.assign(db.trades[e.tradeId], { newListingId: r.newListingId, targetPrice: e.to, listedAt: Date.now(), status: 'anunciado', note: 'Piloto: reanunciado após ajuste' }); delete db.relist[e.k]; listbuyTouched = true; }
      else Object.assign(e, { tries: (e.tries || 0) + 1, lastTry: Date.now(), error: r.error || '' });
      relistTouched = true;
    }
  }
  if (relistTouched) save('relist', db.relist);
  for (const r of res) {
    if (r.ok && r.type === 'reprice' && r.tradeId && r.newListingId && db.trades[r.tradeId]) {
      Object.assign(db.trades[r.tradeId], { newListingId: r.newListingId, targetPrice: r.to, listedAt: Date.now(), note: 'Piloto automático: ' + (r.why || '') });
    }
  }
  for (const r of res) {
    if (String(r.tradeId || '').startsWith('relist:')) continue;
    const t = (r.type === 'buy' || r.type === 'listbuy') && r.tradeId && db.trades[r.tradeId];
    if (!t) continue;
    if (r.type === 'listbuy') { if (r.ok && r.newListingId) Object.assign(t, { status: 'anunciado', newListingId: r.newListingId, listedAt: Date.now(), note: 'Piloto automático: anunciado' }); else Object.assign(t, { listTries: (t.listTries || 0) + 1, listTriedAt: Date.now(), note: 'Piloto: ' + (r.error || 'não anunciado') }); listbuyTouched = true; continue; }
    if (!r.ok) Object.assign(t, { status: 'falhou', note: 'Piloto: ' + (r.error || 'não comprado') });
    else if (r.newListingId) Object.assign(t, { status: 'anunciado', boughtAt: r.boughtAt || Date.now(), newListingId: r.newListingId, listedAt: Date.now(), note: 'Piloto automático: comprado e anunciado' });
    else Object.assign(t, { status: 'comprado', boughtAt: r.boughtAt || Date.now(), note: 'Piloto: comprado; anuncio no próximo ciclo (' + (r.error || '') + ')' });
  }
  if (listbuyTouched || res.some((r) => (r.type === 'reprice' || r.type === 'buy') && r.tradeId)) save('trades', db.trades);
  autoLog({ kind: 'feito', acct, writes: res.reduce((s, r) => s + (r.ok ? (r.type === 'reprice' || r.type === 'buy' ? 2 : 1) : 0), 0), results: res.map(({ type, nome, to, ok, error }) => ({ type, nome, to, ok, error })) });
  return { ok: true };
}

/* Conta 2's autopilot. It manages only the autopilot's own positions on that character (bought there, or traded over
   from main) and never the character's own gear: no bag listings, no NPC pulls, nothing flagged. It buys the middle
   band (resale altMin..altMax) with its own zeny, inside the shared lab budget, and lists what arrives from main. */
function altPlan(p, cfg) {
  const M = multiCfg(), now = Date.now();
  db.alt.seenAt = now; if (p.zeny != null) db.alt.zeny = Number(p.zeny) || 0; if (p.nome) db.alt.nome = String(p.nome).slice(0, 40);
  const isAltT = (t) => acctOfT(t) === 'alt';
  const tradeBy = new Map(Object.values(db.trades).filter((t) => t.newListingId && isAltT(t)).map((t) => [t.newListingId, t]));
  const mine = (p.mine || []).filter((l) => l.status === undefined || l.status === 'ATIVA');
  const isNudge = (l) => (l.quantidade || 1) === 1 && l.precoMinor === 9999999;
  const numKey = (id, ref, o) => id + '|' + (ref || 0) + '#' + (o || []).map((x) => String(x.texto || x).replace(/[^0-9+%-]/g, '')).sort().join('|');
  // arrivals: pieces main asked to trade over that are now in this character's bag (same item, refine and rune numbers)
  const bag = (p.bag || []).filter((b) => b.podeListar === true && !b.motivo && GEAR_C.has(b.categoria) && (b.quantidade || 1) === 1);
  const inBag = new Map(); for (const b of bag) { const k = numKey(b.itemId, b.refino, b.opcoes); inBag.set(k, (inBag.get(k) || 0) + 1); }
  for (const t of Object.values(db.trades)) if (isAltT(t) && t.status === 'comprado') { const k = numKey(t.itemId, t.refino, t.opcoes); if (inBag.get(k)) inBag.set(k, inBag.get(k) - 1); }
  let touched = false;
  for (const t of Object.values(db.trades)) {
    if (!(t.transfer && t.transfer.state === 'pedido') || acctOfT(t) !== 'main' || t.status !== 'comprado') continue;
    const k = numKey(t.itemId, t.refino, t.opcoes); if (!inBag.get(k)) continue;
    inBag.set(k, inBag.get(k) - 1);
    Object.assign(t, { acct: 'alt', transfer: { ...t.transfer, state: 'chegou', arrivedAt: now }, note: 'Chegou na conta 2: anuncia lá' });
    delete t.listTries; delete t.listTriedAt; touched = true;
    pushAlert('alt', 'chegou', `✅ Chegou na conta 2: ${t.nome}${t.refino ? ' +' + t.refino : ''}, anunciando`, 'chegou|' + t.id);
  }
  if (touched) save('trades', db.trades);
  save('alt', db.alt);
  /* Relists that gave up after 12 tries (the market had not seen the piece back yet) whose piece IS in conta 2's market
     bag now: try again here. (2026-12-07: a Claymore, a Brinco and others sat in the bag for days, never relisted.) */
  {
    let rq = false;
    const left = new Map(inBag);   // pieces already queued here (an active relist) are taken first
    for (const e of Object.values(db.relist)) if (acctOfT(e) === 'alt' && (e.tries || 0) < 12) { const k = numKey(e.itemId, e.refino, e.opcoes); if (left.get(k)) left.set(k, left.get(k) - 1); }
    for (const e of Object.values(db.relist)) {
      if ((e.tries || 0) < 12) continue;
      const k = numKey(e.itemId, e.refino, e.opcoes); if (!left.get(k)) continue;
      left.set(k, left.get(k) - 1); Object.assign(e, { acct: 'alt', tries: 0, lastTry: 0 }); if (e.tradeId && db.trades[e.tradeId]) db.trades[e.tradeId].acct = 'alt'; rq = true;
    }
    if (rq) save('relist', db.relist);
  }
  // bag pieces you marked "vender" on conta 2 (unlocked gear, not an autopilot piece already handled above)
  const busy = new Map();
  for (const t of Object.values(db.trades)) if (isAltT(t) && t.status === 'comprado') { const k = numKey(t.itemId, t.refino, t.opcoes); busy.set(k, (busy.get(k) || 0) + 1); }
  for (const e of Object.values(db.relist)) if (acctOfT(e) === 'alt' && (e.tries || 0) < 12) { const k = numKey(e.itemId, e.refino, e.opcoes); busy.set(k, (busy.get(k) || 0) + 1); }
  const toSell = bag.filter((b) => {
    if (db.flags[rkey(b.itemId, b.refino, b.opcoes)] !== 'vender') return false;
    const k = numKey(b.itemId, b.refino, b.opcoes); if (busy.get(k)) { busy.set(k, busy.get(k) - 1); return false; }
    return true;
  });
  const own = mine.filter((l) => !isNudge(l) && tradeBy.has(l.id) && (l.quantidade || 1) === 1).sort((a, b) => (a.criadaEm || 0) - (b.criadaEm || 0));
  if (!p.rivals) {
    const need = [...new Set(toSell.slice(0, cfg.maxList || 4).map((b) => b.itemId))].concat([...own].sort((a, b) => (rivalSeen.get(a.itemId) || 0) - (rivalSeen.get(b.itemId) || 0)).map((l) => l.itemId));
    return { on: true, dry: !!cfg.dry, role: 'alt', needRivals: [...new Set(need)].slice(0, 8) };
  }
  for (const id of Object.keys(p.rivals)) rivalSeen.set(Number(id), now);
  const ownIds = new Set(mine.map((l) => l.id).concat(Object.values(db.trades).map((t) => t.listingId), Object.values(db.listings).filter((l) => l.status === 'ATIVA').map((l) => l.id)));
  const cheapestFor = (x) => {
    const L = p.rivals[x.itemId]; if (!L) return undefined;
    const r = L.filter((a) => !ownIds.has(a.id) && (a.qtd || 1) === 1 && (a.refino || 0) >= (x.refino || 0) && (!hasCardIn(x.cartas) || hasCardIn(a.cartas)) && atLeast(a.opcoes, x.opcoes)).map((a) => a.precoMinor);
    return r.length ? Math.min(...r) : null;
  };
  const actions = [];
  for (const l of mine) if (isNudge(l) && (l.travadaAte || 0) < now - 60000) actions.push({ type: 'pull', listingId: l.id, itemId: l.itemId, nome: l.nome, why: 'anúncio provisório (destravado)' });
  const lb = listBudget('alt');
  const relistAlt = Object.values(db.relist).filter((e) => acctOfT(e) === 'alt' && (e.tries || 0) < 12);
  const waitingAlt = Object.values(db.trades).filter((t) => (t.auto || t.transfer) && isAltT(t) && t.status === 'comprado');
  let room = lb.left - relistAlt.length - waitingAlt.length;
  const spare = () => room > M.reserve;
  let reprices = 0, cutsTouched = false;
  for (const l of own) {
    if (reprices >= cfg.maxReprice || relistAlt.length || !spare()) break;
    if ((l.travadaAte || 0) > now) continue;
    const t = tradeBy.get(l.id), c = cheapestFor(l), age = now - (l.criadaEm || now);
    if (c === undefined && !(age > 24 * 36e5)) continue;
    const r = sellTarget(l, { c, t, now, cfg });
    if (!r || r.wait) continue;
    if (!cfg.dry) { db.cuts[r.ck] = { at: now, from: l.precoMinor, to: r.to }; cutsTouched = true; }
    actions.push({ type: 'reprice', listingId: l.id, itemId: l.itemId, nome: l.nome, refino: l.refino || 0, opcoes: l.opcoes || [], cartas: l.cartas || [], from: l.precoMinor, to: r.to, tradeId: t.id, why: r.why });
    reprices++; room--;
  }
  let lbLeft = Math.max(0, lb.left);
  for (const e of relistAlt) if (now - (e.lastTry || 0) > 2 * 60000 && lbLeft > 0) {
    actions.push({ type: 'listbuy', tradeId: 'relist:' + e.k, tries: Math.min(1, e.tries || 0), kind: 'gear', itemId: e.itemId, nome: e.nome, refino: e.refino || 0, opcoes: e.opcoes || [], qty: 1, to: e.to, why: 'relistar depois do ajuste de preço' }); lbLeft--; }
  for (const t of waitingAlt) {
    if (lbLeft <= 0) break;
    if ((t.listTries || 0) >= 3 && now - (t.listTriedAt || 0) < 3 * 36e5) continue;
    actions.push({ type: 'listbuy', tradeId: t.id, tries: t.listTries || 0, kind: t.kind, itemId: t.itemId, nome: t.nome, refino: t.refino || 0, opcoes: t.opcoes || [], qty: t.qty || 1, to: t.targetPrice, why: t.transfer ? 'chegou da conta principal' : 'comprado antes, ainda sem anúncio' }); lbLeft--;
  }
  {
    const minL = Math.max(30000, bagCfg().listMin || 0);
    let free = 50 - mine.length - (cfg.keepFree ?? 2), lists = 0;
    for (const b of toSell) {
      if (lists >= (cfg.maxList || 4) || free <= 0 || lbLeft <= 0) break;
      const c = cheapestFor(b); if (c === undefined) continue;   // rivals not read this cycle
      const val = pieceValue(b);
      const to = Math.max(minL, nice(Math.min(0.85 * (val || minL), c != null ? 0.97 * c : Infinity)));
      actions.push({ type: 'list', itemId: b.itemId, nome: (db.items[b.itemId + '|ZENY'] || {}).nome || '#' + b.itemId, refino: b.refino || 0, opcoes: b.opcoes || [], cartas: b.cartas || [], key: rkey(b.itemId, b.refino, b.opcoes), to, why: 'marcado "vender" (conta 2)' });
      lists++; free--; lbLeft--; room--;
    }
  }
  // buys: the middle band, paid with this character's zeny (keeps a little for fees)
  if (cfg.autoBuy) {
    const lab = { ...DEFAULT_SETTINGS.lab, ...(db.settings.lab || {}) };
    const d0 = new Date(); d0.setUTCHours(0, 0, 0, 0);
    const T = Object.values(db.trades), openT = T.filter((t) => !['vendido', 'cancelado', 'falhou'].includes(t.status));
    let used = openT.reduce((a, t) => a + (t.buyPrice || 0), 0), positions = openT.length;
    let buys = T.filter((t) => t.auto && isAltT(t) && !t.transfer && t.openedAt >= d0.getTime() && t.status !== 'falhou').length;
    let wallet = (db.alt.zeny || 0) - M.altKeepZeny;
    const free0 = 50 - mine.length - M.reserve;
    let free = free0;
    // waiting for conta 2's market: its own unlisted buys plus the pieces main asked to trade over
    let waitN = waitingAlt.length + Object.values(db.trades).filter((t) => t.transfer && t.transfer.state === 'pedido' && acctOfT(t) === 'main').length;
    const canWait = () => waitN < Math.max(cfg.maxWaiting ?? 2, free0);
    const fresh = db.deals.list.filter((d) => d.status === 'aberta' && d.kind === 'gear' && now - d.at < 30 * 60000 && d.resale >= M.altMin && d.resale < M.altMax).sort((a, b) => b.score - a.score);
    for (const d of fresh) {
      if (buys >= M.altMaxBuysDay || free <= 0 || positions >= lab.maxPositions || !spare() || !canWait()) break;
      const cost = d.price;
      if (!(cost > 0) || cost > M.altMaxPerItem || cost > wallet || used + cost > lab.budget) continue;
      if (T.some((t) => t.listingId === d.id)) continue;
      if (buyRisk(d, T, cfg)) continue;
      if (!(d.opcoes || []).some((o) => DEAL.topStat.test(String(o.texto || o)))) continue;
      if (d.criadaEm && now - d.criadaEm > 24 * 36e5) continue;
      if (d.roi < (d.tier === 'A' ? (cfg.buyMinRoi ?? 0.9) + 0.1 : (cfg.buyMinRoi ?? 0.9))) continue;
      const id = 't' + now.toString(36) + Math.random().toString(36).slice(2, 6);
      if (!cfg.dry) db.trades[id] = { id, acct: 'alt', listingId: d.id, itemId: d.itemId, nome: d.nome, icone: d.icone, refino: d.refino || 0, opcoes: d.opcoes || [], cartas: d.cartas || [],
        buyPrice: cost, targetPrice: d.resale, qty: 1, kind: 'gear', fair: d.fair || d.resale, status: 'comprando', openedAt: now, auto: true, log: [] };
      actions.push({ type: 'buy', tradeId: cfg.dry ? null : id, kind: 'gear', itemId: d.itemId, nome: d.nome, refino: d.refino || 0, opcoes: d.opcoes || [], cartas: d.cartas || [],
        listings: [{ id: d.id, unit: d.price, qtd: 1 }], qty: 1, from: cost, to: d.resale, why: `oferta ${d.tier}: lucro ~${d.profit} (conta 2)` });
      if (!cfg.dry) d.status = 'comprando';
      buys++; used += cost; wallet -= cost; positions++; free--; room--; waitN++;
    }
    if (!cfg.dry && actions.some((a) => a.type === 'buy')) { save('trades', db.trades); save('deals', db.deals); }
  }
  if (cutsTouched) save('cuts', db.cuts);
  const writesLeft = cfg.maxDay - autoWritesToday();
  const plan = actions.slice(0, Math.max(0, writesLeft));
  lastPlanAlt = plan; save('lastplan-alt', plan);
  autoLog({ kind: cfg.dry ? 'simulado' : 'plano', acct: 'alt', actions: plan.map(({ type, nome, from, to, why }) => ({ type, nome, from, to, why })) });
  return { on: true, dry: !!cfg.dry, role: 'alt', actions: plan, budget: lb, soonMin: !cfg.dry && (relistAlt.length || plan.some((a) => a.type === 'reprice') || waitingAlt.length
    // pieces still to arrive by trade, or bought and not yet in the bag: look again in ~3 min instead of ~30
    || Object.values(db.trades).some((t) => t.transfer && t.transfer.state === 'pedido')) ? 3 : 0 };
}

/* The game tab asks who it is (main / conta 2 / off) once it has the session. */
function whoami(p) {
  const role = roleOf(p.acct, Array.isArray(p.ids) ? p.ids : null);
  if (role === 'main' && p.nome && (db.settings.multi || {}).mainNome !== String(p.nome)) { db.settings.multi = { ...(db.settings.multi || {}), mainNome: String(p.nome).slice(0, 40) }; save('settings', db.settings); }
  if (role === 'alt') { db.alt.seenAt = Date.now(); if (p.zeny != null) db.alt.zeny = Number(p.zeny) || 0; if (p.nome) db.alt.nome = String(p.nome).slice(0, 40); save('alt', db.alt); }
  return { role, multi: multiCfg().on };
}
/* Every few minutes each game tab sends its market history (one read) and gets back the alerts it has not shown yet
   (sales, buys and transfer requests of both accounts) plus, on main, the pieces to trade over to conta 2. */
function poll(p) {
  const role = roleOf(p.acct, null);
  if (role === 'off') return { role, alerts: [] };
  const acct = role === 'alt' ? 'alt' : 'main';
  if (Array.isArray(p.events) && p.events.length) ingestMine({ at: Date.now(), listings: [], events: p.events, complete: false }, acct);
  if (acct === 'alt') { db.alt.seenAt = Date.now(); if (p.zeny != null) db.alt.zeny = Number(p.zeny) || 0; save('alt', db.alt); }
  if (acct === 'main' && multiCfg().on && db.alt.seenAt && Date.now() - db.alt.seenAt > 30 * 60000)
    pushAlert('main', 'conta2', `⚠ A conta 2 está sem contato desde ${new Date(db.alt.seenAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}: abra o Mercado na aba dela (sessão ociosa) ou clique no RCI Sync lá. Enquanto isso ela não compra nem ajusta preços.`, 'altoff|' + db.alt.seenAt);
  const seen = (db.alerts.seen ||= {}), key = String(p.acct ?? 'main'), since = seen[key] || Date.now() - 15 * 60000;
  const alerts = db.alerts.list.filter((a) => a.at > since).reverse().map(({ at, acct: a, kind, text }) => ({ at, acct: a, kind, text }));
  seen[key] = Date.now(); save('alerts', db.alerts);
  const transfers = acct === 'main' ? Object.values(db.trades).filter((t) => t.transfer && t.transfer.state === 'pedido' && acctOfT(t) === 'main')
    .map((t) => ({ nome: t.nome, refino: t.refino || 0, opcoes: (t.opcoes || []).map((o) => o.texto || o), at: t.transfer.at })) : [];
  return { role, alerts, transfers, budget: listBudget(acct) };
}

/* The bookmark is only a loader: it opens the dashboard, which sends back the CURRENT sync.js, so updating the
   server updates the bookmark too (the old bookmark carried a frozen copy of the code). */
function bookmarklet() {
  const O = `http://${HOST}:${PORT}`;
  const src = `(()=>{const O='${O}',n=Math.random().toString(36).slice(2)+Date.now().toString(36);` +
    `const p=window.open(O+'/?boot='+n,'rci-tracker');if(!p){alert('Permita pop-ups para este site e clique de novo.');return;}` +
    `const h=(e)=>{if(e.origin!==O||!e.data||e.data.rci!=='code'||e.data.nonce!==n)return;removeEventListener('message',h);` +
    `try{(new Function('__RCI_POP','__RCI_NONCE',e.data.code))(p,n);}catch(x){alert('RCI Sync: '+x.message);}};` +
    `addEventListener('message',h);})();`;
  return 'javascript:' + encodeURIComponent(src);
}

const server = http.createServer(async (req, res) => {
  // Only same-origin browser use: reject cross-site writes outright.
  const origin = req.headers.origin;
  // DNS rebinding: a page on another domain that resolves to 127.0.0.1 would still send its own Host header
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(String(req.headers.host || ''))) return send(res, 403, { error: 'forbidden host' });
  if (req.method !== 'GET' && origin && origin !== `http://${HOST}:${PORT}`) return send(res, 403, { error: 'forbidden origin' });
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  try {
    if (url.pathname === '/api/state' && req.method === 'GET') {
      return send(res, 200, {
        settings: db.settings, scans: db.scans, items: Object.values(db.items), mails: Object.values(db.mails).filter((m) => (m.firstSeen || 0) >= launchAt()),
        syncs: db.syncs.slice(-30), details: db.details, launchAt: launchAt(),
        // both accounts, each row tagged: the app shows which account holds it (conta 2's records stay apart on disk)
        listings: [...liveListings().map((l) => ({ ...l, acct: 'main' })), ...Object.values(db.alt.listings).filter((l) => l.status === 'ATIVA' || (l.criadaEm || 0) >= launchAt()).map((l) => ({ ...l, acct: 'alt' }))],
        events: [...liveEvents().map((e) => ({ ...e, acct: 'main' })), ...Object.values(db.alt.events).filter((e) => (e.em || 0) >= launchAt()).map((e) => ({ ...e, acct: 'alt' }))],
        accounts: { main: { id: multiCfg().mainId, nome: multiCfg().mainNome || '' }, alt: multiCfg().altId ? { id: multiCfg().altId, nome: db.alt.nome || '', zeny: db.alt.zeny, seenAt: db.alt.seenAt, on: multiCfg().on } : null },
        counts: db.counts, trades: Object.values(db.trades).filter((t) => !t.own).map((t) => ({ ...t, acct: acctOfT(t) })).sort((a, b) => b.openedAt - a.openedAt), queue: Object.values(db.queue).sort((a, b) => a.addedAt - b.addedAt), tape: Object.values(db.tape).sort((a, b) => b.at - a.at).slice(0, 3000), plan: syncPlan(), deltas: prevMins(), fair: myFair(), sim: runes.sim(), study: runes.lastStudy(),
      });
    }
    let m = url.pathname.match(/^\/api\/item\/(\d+)$/);
    if (m && req.method === 'GET') {
      const id = m[1];
      const items = Object.values(db.items).filter((x) => String(x.itemId) === id);
      const details = Object.values(db.details).filter((d) => String(d.itemId) === id);
      return send(res, 200, { items, details, history: liveHistory(db.history[id]), comps: runes.compsRaw(id), series: Object.fromEntries(items.map((x) => [x.key, series.get(x.key) || []])) });
    }
    if (url.pathname === '/api/ingest' && req.method === 'POST') {
      const p = await readBody(req);
      let out;
      if (p.kind === 'market') out = ingestMarket(p);
      else if (p.kind === 'details') { out = (p.list || []).map(ingestDetail); save('details', db.details); save('history', db.history); }
      else if (p.kind === 'mails') out = ingestMails(p);
      else if (p.kind === 'mine') {
        // conta 2's listings go to its own records; an unknown or switched-off character is ignored
        const role = roleOf(p.acct, (p.listings || []).filter((l) => l.status === 'ATIVA').map((l) => l.id));
        out = role === 'off' ? { ignored: true } : ingestMine(p, role === 'alt' ? 'alt' : 'main');
      }
      else if (p.kind === 'tape') out = ingestTape(p);
      else if (String(p.kind).startsWith('runes-')) out = runes.ingest(p);
      else if (p.kind === 'sync-done') { db.syncs.push({ at: Date.now(), ...p.summary }); save('syncs', db.syncs); out = { ok: true }; }
      else return send(res, 400, { error: 'unknown kind' });
      return send(res, 200, { ok: true, out });
    }
    if (url.pathname === '/api/settings' && req.method === 'POST') {
      const p = await readBody(req);
      // auto / lab / bag are merged key by key: a control that sends one setting must not wipe the others
      const next = { ...db.settings };
      for (const [k, v] of Object.entries(p || {})) next[k] = ['auto', 'lab', 'bag', 'multi'].includes(k) && v && typeof v === 'object' && !Array.isArray(v) ? { ...(db.settings[k] || {}), ...v } : v;
      const clamp = (o, k, lo, hi) => { if (o && o[k] != null) { const n = Number(o[k]); if (isFinite(n)) o[k] = Math.min(hi, Math.max(lo, n)); else delete o[k]; } };
      if (p && p.auto) for (const [k, lo, hi] of [['everyMin', 20, 240], ['maxReprice', 1, 40], ['maxList', 0, 12], ['maxDay', 0, 300], ['sellStart', 0.6, 1.3], ['sellDrop', 0, 0.3], ['maxStep', 0.05, 0.6], ['buyMinRoi', 0.2, 3], ['maxBuysDay', 0, 30], ['maxSpendDay', 0, 50e6], ['minNet', 0, 50e6], ['keepFree', 0, 20]]) clamp(next.auto, k, lo, hi);
      if (p && p.lab) for (const [k, lo, hi] of [['budget', 0, 200e6], ['maxPositions', 0, 150], ['maxPerItem', 0, 50e6]]) clamp(next.lab, k, lo, hi);
      if (p && p.multi) for (const [k, lo, hi] of [['dayLimit', 10, 1000], ['reserve', 0, 50], ['mainMin', 0, 100e6], ['altMin', 0, 100e6], ['altMax', 0, 100e6], ['altMaxBuysDay', 0, 60], ['altMaxPerItem', 0, 50e6], ['altKeepZeny', 0, 50e6]]) clamp(next.multi, k, lo, hi);
      if (p && p.bag) for (const [k, lo, hi] of [['listMin', 0, 50e6], ['npcMax', 0, 50e6]]) clamp(next.bag, k, lo, hi);
      db.settings = next;
      save('settings', db.settings);
      return send(res, 200, { ok: true, settings: db.settings, plan: syncPlan() });
    }
    // insights page (/insights.html): everything already stored, slimmed to one read
    if (url.pathname === '/api/insights' && req.method === 'GET') {
      const fresh = Date.now() - 2 * 864e5;
      const items = Object.values(db.items).filter((i) => i.moeda === 'ZENY' && (i.lastSeen || 0) >= fresh && (i.vendas7Dias || 0) > 0)
        .map((i) => ({ id: i.itemId, nome: i.nome, icone: i.icone, cat: i.categoria, tipo: i.tipo, sold7: i.vendas7Dias || 0, avg7: i.media7DiasMinor || 0, listings: i.anuncios || 0, minAsk: i.menorUnitarioMinor || 0, trend: i.variacaoPercentual ?? null }))
        .map((i) => ({ ...i, turnover: i.sold7 * i.avg7, sellThrough: i.sold7 / (i.sold7 + i.listings || 1) }))
        .sort((a, b) => b.turnover - a.turnover).slice(0, 400);
      const tape = Object.values(db.tape).filter((t) => t.at >= Date.now() - 14 * 864e5)
        .map((t) => ({ at: t.at, id: t.itemId, nome: t.nome, cat: t.categoria, slot: slotOf(t.tipo || db.items[t.itemId + '|ZENY']?.tipo, t.categoria), unit: t.unit, count: t.count || 1, refino: t.refino || 0, runes: (t.opcoes || []).map((o) => String(o.texto || o).replace(' variável', '')), matched: !!t.matched }));
      const rm = runes.summary().models || {};
      const slots = Object.values(rm).map((m) => ({ slot: m.slot, n: m.n, items: m.items, r2: m.r2, medianUnit: m.medianUnit, refPct: m.refPct, cardPct: m.cardPct,
        stats: (m.stats || []).map((s) => ({ stat: s.stat, n: s.n, perPointPct: s.perPointPct, premMed: s.premMed, premP90: s.premP90, medVal: s.medVal, p90Val: s.p90Val })) }));
      const trades = Object.values(db.trades).map((t) => ({ nome: t.nome, icone: t.icone, status: t.status, buy: t.buyPrice, target: t.targetPrice, net: t.net ?? null, profit: t.profit ?? null, openedAt: t.openedAt, soldAt: t.soldAt || null, auto: !!t.auto }));
      return send(res, 200, { at: Date.now(), cfg: bagCfg(), items, tape, slots, trades, index: priceIndex() });
    }
    // the game's island (Ajustes): a few live knobs, each clamped to a safe range, answered with the fresh plan
    if (url.pathname === '/api/island' && req.method === 'POST') {
      const p = await readBody(req), S = db.settings;
      const num = (v, lo, hi) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Math.round(Number(v)))) : null);
      const changed = [];
      if (p.netBudget != null) { const v = num(p.netBudget, 30, 400); if (v != null) { S.netBudget = v; changed.push('leituras/h ' + v); } }
      if (p.auto) {
        const a = { ...(S.auto || {}) };
        if (typeof p.auto.on === 'boolean') a.on = p.auto.on;
        if (typeof p.auto.dry === 'boolean') a.dry = p.auto.dry;
        if (typeof p.auto.fast === 'boolean') a.fast = p.auto.fast;
        for (const [k, lo, hi] of [['everyMin', 20, 240], ['maxBuysDay', 0, 30], ['maxSpendDay', 0, 20e6], ['maxReprice', 1, 12]]) if (p.auto[k] != null) { const v = num(p.auto[k], lo, hi); if (v != null) a[k] = v; }
        S.auto = a; changed.push('piloto');
      }
      if (p.bag) {
        const b = bagCfg();
        const lm = p.bag.listMin != null ? num(p.bag.listMin, 0, 5e6) : null, nm = p.bag.npcMax != null ? num(p.bag.npcMax, 0, 5e6) : null;
        if (lm != null) b.listMin = lm;
        if (nm != null) b.npcMax = nm;
        b.npcMax = Math.min(b.npcMax, b.listMin);
        S.bag = b; S.auto = { ...(S.auto || {}), minNet: b.listMin }; changed.push(`mochila: mercado ≥${b.listMin}, NPC <${b.npcMax}`);
      }
      save('settings', S);
      if (changed.length) autoLog({ kind: 'ajuste', text: 'Ajustado na ilha do jogo: ' + changed.join(' · ') });
      return send(res, 200, { ok: true, plan: syncPlan() });
    }
    if (url.pathname === '/api/runes' && req.method === 'GET') return send(res, 200, runes.summary());
    if (url.pathname === '/api/opportunities' && req.method === 'GET') return send(res, 200, runes.opportunities());
    if (url.pathname === '/api/study/latest' && req.method === 'GET') return send(res, 200, runes.latestByItem());
    if (url.pathname === '/api/slot' && req.method === 'GET') return send(res, 200, runes.slotReport(url.searchParams.get('name') || ''));
    if (url.pathname === '/api/estimate/runes' && req.method === 'GET') return send(res, 200, runes.runeOptions(Number(url.searchParams.get('itemId'))));
    if (url.pathname === '/api/estimate' && req.method === 'POST') return send(res, 200, estimate(await readBody(req)));
    if (url.pathname === '/api/fair' && req.method === 'POST') {
      const p = await readBody(req);
      return send(res, 200, { fair: runes.fair(p), hazard: runes.baseHazard(Number(p.itemId)), sim: runes.sim(), comps: runes.latestListings(Number(p.itemId)) });
    }
    if (url.pathname === '/api/npc' && req.method === 'POST') {
      const p = await readBody(req);
      let n = 0;
      for (const [id, price] of Object.entries(p.prices || {})) if (Number.isFinite(price) && price >= 0) { db.npc[id] = { price, at: Date.now() }; n++; }
      if (n) save('npc', db.npc);
      return send(res, 200, { ok: true, learned: n, total: Object.keys(db.npc).length });
    }
    if (url.pathname === '/api/bag' && req.method === 'POST') {
      const body = await readBody(req), verdicts = bagVerdicts(body);
      const bagAcct = roleOf(body.acct, null) === 'alt' ? 'alt' : 'main';
      // the last bag each account's Mochila overlay saw: lets us check which pieces were bought by us
      try { fs.writeFileSync(path.join(DATA, bagAcct === 'alt' ? 'lastbag-alt.json' : 'lastbag.json'), JSON.stringify({ at: Date.now(), items: (body.items || []).map((x, i) => ({ ...x, v: verdicts[i] && verdicts[i].v, net: verdicts[i] && verdicts[i].net, flag: verdicts[i] && verdicts[i].flag })) })); } catch {}
      // pieces waiting to be traded to conta 2 wear the "conta 2" badge in the Mochila
      // the autopilot's own pieces in this bag wear a badge the player can't change and the NPC window never sells:
      // main -> "conta 2" (to trade over) or "piloto" (waiting to be listed); conta 2 -> "piloto" (bought there or arrived)
      const mark = new Map();   // numKey -> [flag, ...]
      const add = (t, f) => { const k = numKeyOf(t.itemId, t.refino, t.opcoes); if (!mark.has(k)) mark.set(k, []); mark.get(k).push(f); };
      for (const t of Object.values(db.trades)) {
        const asked = t.transfer && t.transfer.state === 'pedido' && acctOfT(t) === 'main';
        if (bagAcct === 'main') { if (asked) add(t, 'conta2'); else if (acctOfT(t) === 'main' && t.status === 'comprado') add(t, 'piloto'); }
        else if (asked || (acctOfT(t) === 'alt' && t.status === 'comprado')) add(t, 'piloto');
      }
      (body.items || []).forEach((x, i) => { const m = mark.get(numKeyOf(x.itemId, x.refino, x.opcoes)); if (m && m.length && verdicts[i]) verdicts[i].flag = m.shift(); });
      return send(res, 200, { ok: true, verdicts });
    }
    if (url.pathname === '/api/auto/plan' && req.method === 'POST') return send(res, 200, autoPlan(await readBody(req)));
    if (url.pathname === '/api/auto/report' && req.method === 'POST') return send(res, 200, autoReport(await readBody(req)));
    if (url.pathname === '/api/plan' && req.method === 'GET') return send(res, 200, { plan: syncPlan() });   // the in-tab relay's light start
    if (url.pathname === '/api/whoami' && req.method === 'POST') { const b = await readBody(req), w = whoami(b); console.log(new Date().toLocaleTimeString(), 'whoami', b.acct, b.nome || '', '->', w.role); return send(res, 200, w); }
    if (url.pathname === '/api/poll' && req.method === 'POST') return send(res, 200, poll(await readBody(req)));
    if (url.pathname === '/api/auto/preview' && req.method === 'GET') {
      const over = {};
      for (const k of ['sellStart', 'sellDrop', 'maxStep']) { const v = Number(url.searchParams.get(k)); if (url.searchParams.has(k) && isFinite(v)) over[k] = v; }
      if (url.searchParams.has('raise')) over.raise = url.searchParams.get('raise') !== '0';
      if (url.searchParams.get('acct') === 'alt') over.acct = 'alt';
      return send(res, 200, { rows: sellPreview(over), cuts: db.cuts });
    }
    if (url.pathname === '/api/auto' && req.method === 'GET') return send(res, 200, { cfg: autoCfg(), today: autoWritesToday(), log: db.autolog.slice(0, 60), flags: db.flags, relist: Object.values(db.relist).filter((e) => (e.tries || 0) < 12), flaggedBag: db.flaggedBag || null,
      multi: { ...multiCfg(), alt: { nome: db.alt.nome, zeny: db.alt.zeny, seenAt: db.alt.seenAt, online: altOnline(), budget: listBudget('alt'),
        listings: Object.values(db.alt.listings).filter((l) => l.status === 'ATIVA').length }, budget: listBudget('main'),
        transfers: Object.values(db.trades).filter((t) => t.transfer && t.transfer.state === 'pedido').map((t) => ({ id: t.id, nome: t.nome, refino: t.refino || 0, opcoes: (t.opcoes || []).map((o) => o.texto || o), at: t.transfer.at })) },
      alerts: db.alerts.list.slice(0, 30) });
    if (url.pathname === '/api/flags' && req.method === 'POST') {
      const p = await readBody(req);
      if (typeof p.key !== 'string' || p.key.length > 300) return send(res, 400, { error: 'key' });
      if (['manter', 'vender', 'npc', 'conta2'].includes(p.flag)) db.flags[p.key] = p.flag; else delete db.flags[p.key];
      save('flags', db.flags);
      return send(res, 200, { ok: true, flag: db.flags[p.key] || null });
    }
    if (url.pathname === '/api/deals' && req.method === 'POST') return send(res, 200, { ok: true, deals: scanDeals(await readBody(req)) });
    if (url.pathname === '/api/deals/test' && req.method === 'GET') { let p = {}; try { p = JSON.parse(fs.readFileSync(file('deals-last'), 'utf8')); } catch {} const deals = scanDeals(p, true); return send(res, 200, { deals, dbg: scanDeals.dbg }); }
    if (url.pathname === '/api/deals' && req.method === 'GET') return send(res, 200, { list: db.deals.list.slice(0, 120), lastScan: db.deals.lastScan || null, targets: scanTargets() });
    if (url.pathname === '/api/brief' && req.method === 'POST') {
      if (briefRunning) return send(res, 409, { ok: false, error: 'Já tem uma análise sendo gerada.' });
      const p = await readBody(req);
      briefRunning = true;
      try {
        const t0 = Date.now();
        const r = await runClaude(briefPrompt(p), db.settings.briefModel || '');
        if (!r.ok) return send(res, 200, r);
        const id = new Date(t0).toISOString().replace(/[:.]/g, '-');
        const meta = { id, at: t0, ms: Date.now() - t0, focus: p.focus || '', lang: p.lang || 'pt' };
        fs.writeFileSync(path.join(BRIEFS, id + '.md'), r.text);
        fs.writeFileSync(path.join(BRIEFS, id + '.json'), JSON.stringify({ ...meta, digest: p.digest }));
        return send(res, 200, { ok: true, ...meta, text: r.text });
      } finally { briefRunning = false; }
    }
    if (url.pathname === '/api/briefs' && req.method === 'GET') {
      const list = fs.readdirSync(BRIEFS).filter((f) => f.endsWith('.json')).sort().reverse().slice(0, 30).map((f) => { try { const j = JSON.parse(fs.readFileSync(path.join(BRIEFS, f), 'utf8')); return { id: j.id, at: j.at, focus: j.focus, lang: j.lang }; } catch { return null; } }).filter(Boolean);
      return send(res, 200, list);
    }
    m = url.pathname.match(/^\/api\/brief\/([\w-]+)$/);
    if (m && req.method === 'GET') {
      const f = path.join(BRIEFS, m[1] + '.md');
      if (!fs.existsSync(f)) return send(res, 404, { error: 'not found' });
      return send(res, 200, { id: m[1], text: fs.readFileSync(f, 'utf8') });
    }
    if (url.pathname === '/api/queue' && req.method === 'POST') {
      const p = await readBody(req);
      const it = p.item || {};
      if (!it.id) return send(res, 400, { error: 'id' });
      if (p.op === 'remove') delete db.queue[it.id];
      else {
        const prev = db.queue[it.id];
        // an update for a row that no longer exists (e.g. a stale dashboard) must not recreate a half-empty row
        if (p.op === 'update' && !prev) return send(res, 409, { ok: false, error: 'Esta linha não está mais na fila. Recarregue a página.', queue: Object.values(db.queue) });
        const allowed = ['id', 'nome', 'itemId', 'refino', 'opcoes', 'cartas', 'quantidade', 'icone', 'fromPrice', 'toPrice', 'action', 'status', 'note', 'log', 'unlockAt', 'nudged', 'tries'];
        const clean = Object.fromEntries(Object.entries(it).filter(([k]) => allowed.includes(k)));
        db.queue[it.id] = { ...prev, ...clean, addedAt: prev?.addedAt || Date.now(), updatedAt: Date.now() };
      }
      save('queue', db.queue);
      return send(res, 200, { ok: true, queue: Object.values(db.queue).sort((a, b) => a.addedAt - b.addedAt) });
    }
    if (url.pathname === '/api/trade' && req.method === 'POST') {
      const p = await readBody(req);
      const lab = { ...DEFAULT_SETTINGS.lab, ...(db.settings.lab || {}) };
      const open = Object.values(db.trades).filter((t) => !['vendido', 'cancelado', 'falhou'].includes(t.status));
      if (p.op === 'open') {
        // hard limits, checked here so no page can exceed them
        const t = p.trade || {};
        const used = open.reduce((x, y) => x + (y.buyPrice || 0), 0);
        if (open.length >= lab.maxPositions) return send(res, 200, { ok: false, error: `Limite de ${lab.maxPositions} posições abertas.` });
        if (!(t.buyPrice > 0) || t.buyPrice > lab.maxPerItem) return send(res, 200, { ok: false, error: `Acima do limite por item (${lab.maxPerItem}).` });
        if (used + t.buyPrice > lab.budget) return send(res, 200, { ok: false, error: `Sem orçamento: ${lab.budget - used} livres.` });
        if (open.some((x) => x.listingId === t.listingId)) return send(res, 200, { ok: false, error: 'Já tem uma posição neste anúncio.' });
        const id = 't' + Date.now().toString(36);
        db.trades[id] = { id, listingId: t.listingId, itemId: t.itemId, nome: t.nome, icone: t.icone, refino: t.refino || 0, opcoes: t.opcoes || [], cartas: t.cartas || [],
          buyPrice: t.buyPrice, targetPrice: t.targetPrice, fair: t.fair, status: 'comprando', openedAt: Date.now(), log: [] };
        save('trades', db.trades);
        return send(res, 200, { ok: true, trade: db.trades[id] });
      }
      if (p.op === 'update') {
        const t = db.trades[p.id]; if (!t) return send(res, 404, { ok: false, error: 'posição não existe' });
        const allowed = ['status', 'newListingId', 'targetPrice', 'boughtAt', 'listedAt', 'note', 'log', 'nudged', 'net', 'soldAt'];
        for (const [k, v] of Object.entries(p.patch || {})) if (allowed.includes(k)) t[k] = v;
        // a sale marked by hand: net is what reached the mailbox (after the 5% fee)
        if (t.status === 'vendido' && Number.isFinite(t.net)) { t.profit = t.net - t.buyPrice; t.soldAt = t.soldAt || Date.now(); }
        save('trades', db.trades);
        return send(res, 200, { ok: true, trade: t });
      }
      return send(res, 400, { ok: false, error: 'op' });
    }
    if (url.pathname === '/api/export' && req.method === 'GET') {
      res.setHeader('Content-Disposition', `attachment; filename="rci-tracker-${new Date().toISOString().slice(0, 10)}.json"`);
      return send(res, 200, { ...db, snapshots: Object.fromEntries(series) });
    }
    if (url.pathname === '/bookmarklet' && req.method === 'GET') return send(res, 200, bookmarklet(), 'text/plain; charset=utf-8');
    if (url.pathname === '/sync.js' && req.method === 'GET') {
      return send(res, 200, fs.readFileSync(path.join(ROOT, 'sync.js'), 'utf8').replace(/__RCI_ORIGIN__/g, `http://${HOST}:${PORT}`), MIME['.js']);
    }
    // folder URLs (/next/, /legacy/): serve that folder's index.html (read-only)
    if (req.method === 'GET' && url.pathname.length > 1 && url.pathname.endsWith('/')) {
      const ix = path.normalize(path.join(PUB, url.pathname, 'index.html'));
      if (ix.startsWith(PUB) && fs.existsSync(ix)) return send(res, 200, fs.readFileSync(ix), MIME['.html']);
    }
    // static
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const fp = path.normalize(path.join(PUB, rel));
    if (!fp.startsWith(PUB) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) return send(res, 404, { error: 'not found' });
    return send(res, 200, fs.readFileSync(fp), MIME[path.extname(fp)] || 'application/octet-stream');
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: String(e.message || e) });
  }
});

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  server.listen(PORT, HOST, () => console.log(`RCI Market Tracker on http://${HOST}:${PORT}  (data: ${DATA})`));
}
