/* RCI charts: small dependency-free SVG charts with hover/focus tooltips, click-to-filter and keyboard access.
   Columns (optionally stacked), horizontal bars and multi-series lines with a crosshair. One y axis per chart. */
(function () {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const el = (n, a = {}) => { const e = document.createElementNS(NS, n); for (const k in a) if (a[k] != null) e.setAttribute(k, a[k]); return e; };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const short = (v) => {
    if (v == null || !isFinite(v)) return '–';
    const a = Math.abs(v);
    const f = (x, d) => x.toFixed(d).replace(/\.0+$/, '').replace('.', ',');
    if (a >= 1e9) return f(v / 1e9, a >= 1e10 ? 0 : 1) + 'B';
    if (a >= 1e6) return f(v / 1e6, a >= 1e7 ? 0 : 1) + 'M';
    if (a >= 1e3) return f(v / 1e3, a >= 1e4 ? 0 : 1) + 'k';
    return String(Math.round(v));
  };
  function niceMax(v) {
    if (!(v > 0)) return 1;
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
    return 10 * p;
  }
  const plain = (html) => { const d = document.createElement('div'); d.innerHTML = String(html).replace(/<\/(div|b|span)>|<br\s*\/?>/g, '$& · ').replace(/(· )+(?=<\/)/g, ''); return d.textContent.replace(/\s+/g, ' ').replace(/(\s·)+/g, ' ·').replace(/^[\s·]+|[\s·]+$/g, '').trim(); };

  /* ---------- tooltip (one for the page) ---------- */
  let tipEl = null;
  const tip = () => tipEl || (tipEl = document.getElementById('tip')) || (() => { const t = document.createElement('div'); t.id = 'tip'; t.className = 'tip'; t.hidden = true; document.body.appendChild(t); return (tipEl = t); })();
  function place(x, y) {
    const t = tip(), w = t.offsetWidth, h = t.offsetHeight;
    let L = x + 14, T = y - h - 12;
    if (L + w > innerWidth - 8) L = x - w - 14;
    if (L < 8) L = 8;
    if (T < 8) T = y + 18;
    t.style.left = L + 'px'; t.style.top = T + 'px';
  }
  function showTip(evt, html) { const t = tip(); t.innerHTML = html; t.hidden = false; place(evt.clientX, evt.clientY); }
  function showTipAt(node, html) { const r = node.getBoundingClientRect(); const t = tip(); t.innerHTML = html; t.hidden = false; place(r.left + r.width / 2, r.top + 4); }
  const hideTip = () => { tip().hidden = true; };
  // tooltip row: value first (strong), series name after, keyed with a short stroke of the series colour
  const row = (color, value, name) => `<div class="tt-r">${color ? `<i style="background:${color}"></i>` : ''}<b>${value}</b>${name ? ` <span>${name}</span>` : ''}</div>`;
  const head = (t) => `<div class="tt-h">${t}</div>`;

  function empty(host, msg) { host.classList.add('chart'); host.innerHTML = `<div class="empty">${esc(msg || 'Sem dados para este filtro.')}</div>`; }

  function frame(host, H, yMax, { yMin = 0, yFmt = short, ml = 46, mb = 24, mt = 10, mr = 10 } = {}) {
    host.innerHTML = '';
    host.classList.add('chart');
    const W = Math.max(260, Math.round(host.clientWidth || host.parentElement?.clientWidth || 600));
    const m = { l: ml, r: mr, t: mt, b: mb };
    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: '100%', height: H, role: 'img' });
    host.appendChild(svg);
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const y = (v) => m.t + ih - ((v - yMin) / (yMax - yMin || 1)) * ih;
    const g = el('g', { class: 'grid' }), ax = el('g', { class: 'axis' });
    for (let i = 0; i <= 4; i++) {
      const v = yMin + ((yMax - yMin) * i) / 4;
      g.appendChild(el('line', { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v), class: i === 0 && yMin === 0 ? 'base' : '' }));
      const tx = el('text', { x: m.l - 7, y: y(v) + 4, 'text-anchor': 'end' }); tx.textContent = yFmt(v); ax.appendChild(tx);
    }
    svg.append(g, ax);
    return { svg, W, H, m, iw, ih, y, ax };
  }

  // make an SVG node behave like a button: hover/focus tooltip, click/Enter/Space -> onClick
  function interactive(node, { tipHtml, aria, onClick, onHover }) {
    node.setAttribute('tabindex', '0');
    node.setAttribute('role', onClick ? 'button' : 'img');
    node.setAttribute('aria-label', aria || plain(tipHtml || ''));
    node.addEventListener('pointermove', (e) => { onHover && onHover(true); showTip(e, tipHtml); });
    node.addEventListener('pointerleave', () => { onHover && onHover(false); hideTip(); });
    node.addEventListener('focus', () => { onHover && onHover(true); showTipAt(node, tipHtml); });
    node.addEventListener('blur', () => { onHover && onHover(false); hideTip(); });
    if (onClick) {
      node.classList.add('clickable');
      node.addEventListener('click', (e) => { hideTip(); onClick(e); });
      node.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); hideTip(); onClick(e); } });
    }
  }

  const colPath = (x, w, yTop, yBase, r) => {
    const h = yBase - yTop; r = Math.max(0, Math.min(r, w / 2, h));
    return `M${x},${yBase} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + w - r} Q${x + w},${yTop} ${x + w},${yTop + r} V${yBase} Z`;
  };

  /* Columns. data: [{key, label, v | parts:[...], tip}], series: [{name, color}] for stacked parts.
     opts: height, fmt, color, onClick(d), selKey (highlights one, dims the rest), labelEvery */
  function columns(host, data, opts = {}) {
    const { height = 220, fmt = short, color = 'var(--s1)', series = null, onClick = null, selKey = null } = opts;
    if (!data.length || !data.some((d) => (d.parts ? d.parts.some((x) => x > 0) : d.v > 0))) return empty(host, opts.empty);
    const tot = (d) => (d.parts ? d.parts.reduce((a, b) => a + (b || 0), 0) : d.v || 0);
    const f = frame(host, height, niceMax(Math.max(...data.map(tot))), { yFmt: fmt });
    const step = f.iw / data.length, bw = Math.max(3, Math.min(24, step * 0.72));
    const every = opts.labelEvery || Math.ceil(data.length / Math.max(1, Math.floor(f.iw / 58)));
    const base = f.y(0);
    data.forEach((d, i) => {
      const cx = f.m.l + step * i + step / 2;
      const g = el('g', { class: 'mark' + (selKey != null && d.key !== selKey ? ' dim' : '') + (selKey != null && d.key === selKey ? ' sel' : '') });
      const parts = d.parts || [d.v || 0];
      let acc = 0;
      const lastIdx = parts.reduce((li, v, k) => (v > 0 ? k : li), -1);
      parts.forEach((v, k) => {
        if (!(v > 0)) return;
        const y0 = f.y(acc), y1 = f.y(acc + v);
        const gap = k > 0 ? 2 : 0;   // 2px surface gap between stacked segments
        const top = y1, bot = y0 - gap;
        if (bot - top < 0.5) { acc += v; return; }
        const c = series ? series[k].color : color;
        g.appendChild(k === lastIdx ? el('path', { d: colPath(cx - bw / 2, bw, top, bot, 4), fill: c }) : el('rect', { x: cx - bw / 2, y: top, width: bw, height: bot - top, fill: c }));
        acc += v;
      });
      f.svg.appendChild(g);
      if (i % every === 0 || (selKey != null && d.key === selKey)) {
        const t = el('text', { x: cx, y: f.H - 6, 'text-anchor': 'middle', class: selKey != null && d.key === selKey ? 'on' : '' }); t.textContent = d.label; f.ax.appendChild(t);
      }
      const hit = el('rect', { x: cx - step / 2, y: f.m.t, width: step, height: base - f.m.t + 4, fill: 'transparent', class: 'hit' });
      const html = d.tip || (head(esc(d.label)) + (series ? parts.map((v, k) => row(series[k].color, fmt(v), esc(series[k].name))).join('') : row(null, fmt(tot(d)))));
      interactive(hit, { tipHtml: html + (onClick ? `<div class="tt-f">${selKey === d.key ? 'clique para limpar' : 'clique para filtrar'}</div>` : ''), onClick: onClick ? () => onClick(d) : null, onHover: (on) => g.classList.toggle('hov', on) });
      f.svg.appendChild(hit);
    });
  }

  /* Horizontal bars. rows: [{key, label, values:[...], tip, sub}], colors per value. Bars share one baseline. */
  function hbars(host, rows, opts = {}) {
    const { colors = ['var(--s1)'], fmt = short, onClick = null, selKey = null, barH = 14, names = null } = opts;
    if (!rows.length) return empty(host, opts.empty);
    host.innerHTML = ''; host.classList.add('chart');
    const W = Math.max(260, Math.round(host.clientWidth || 500));
    const nS = colors.length, gap = 3, rowH = nS * barH + (nS - 1) * gap + 12;
    const labelW = Math.min(opts.labelW || 180, Math.round(W * 0.42));
    const maxChars = Math.max(8, Math.floor(labelW / 7));
    const max = Math.max(...rows.flatMap((r) => r.values), 0) || 1;
    const x0 = labelW + 8, x1 = W - 52, H = rows.length * rowH + 4;
    const sx = (v) => ((x1 - x0) * Math.max(0, v)) / max;
    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: '100%', height: H, role: 'img' });
    host.appendChild(svg);
    svg.appendChild(el('line', { x1: x0, x2: x0, y1: 0, y2: H - 4, class: 'axisline' }));
    rows.forEach((r, i) => {
      const y = i * rowH;
      const g = el('g', { class: 'mark' + (selKey != null && r.key !== selKey ? ' dim' : '') + (selKey != null && r.key === selKey ? ' sel' : '') });
      const lb = el('text', { x: 0, y: y + rowH / 2, 'dominant-baseline': 'middle', class: 'lbl' + (selKey != null && r.key === selKey ? ' on' : '') });
      lb.textContent = r.label.length > maxChars ? r.label.slice(0, maxChars - 1) + '…' : r.label;
      g.appendChild(lb);
      r.values.forEach((v, k) => {
        const by = y + 6 + k * (barH + gap), w = sx(v);
        if (w > 0.5) {
          const rr = Math.min(4, w, barH / 2);
          g.appendChild(el('path', { d: `M${x0},${by} H${x0 + w - rr} Q${x0 + w},${by} ${x0 + w},${by + rr} V${by + barH - rr} Q${x0 + w},${by + barH} ${x0 + w - rr},${by + barH} H${x0} Z`, fill: colors[k] }));
        }
        if (k === 0 || nS === 1) { const t = el('text', { x: x0 + w + 6, y: by + barH / 2, 'dominant-baseline': 'middle', class: 'val' }); t.textContent = fmt(v); g.appendChild(t); }
      });
      svg.appendChild(g);
      const hit = el('rect', { x: 0, y, width: W, height: rowH, fill: 'transparent', class: 'hit' });
      const html = r.tip || head(esc(r.label)) + r.values.map((v, k) => row(nS > 1 ? colors[k] : null, fmt(v), names ? esc(names[k]) : '')).join('');
      interactive(hit, { tipHtml: html + (onClick ? `<div class="tt-f">${selKey === r.key ? 'clique para limpar' : 'clique para filtrar'}</div>` : ''), onClick: onClick ? () => onClick(r) : null, onHover: (on) => g.classList.toggle('hov', on) });
      svg.appendChild(hit);
    });
  }

  /* Lines on one y axis. series: [{name, color, pts:[{t, v, tip?}]}]
     opts: height, yFmt, xFmt, numericX, logX, band:{color, pts:[{t,lo,hi}]}, marks:[{t,label,color,dash,row}], ref (horizontal
     reference value), zero (include 0 in y), onClick(t), selT, tipFor(t, rows) */
  function lines(host, series, opts = {}) {
    const { height = 220, yFmt = short, numericX = false, logX = false, band = null, marks = [], ref = null, onClick = null, selT = null } = opts;
    series = series.map((s) => ({ ...s, pts: s.pts.filter((p) => p.v != null && isFinite(p.v)).sort((a, b) => a.t - b.t) })).filter((s) => s.pts.length);
    if (!series.length) return empty(host, opts.empty);
    const xs = [...new Set(series.flatMap((s) => s.pts.map((p) => p.t)))].sort((a, b) => a - b);
    const vals = series.flatMap((s) => s.pts.map((p) => p.v)).concat(band ? band.pts.flatMap((b) => [b.lo, b.hi]) : []).concat(ref != null ? [ref] : []);
    let lo = Math.min(...vals), hi = Math.max(...vals);
    if (opts.zero !== false) { lo = Math.min(0, lo); hi = opts.yMax || niceMax(hi); }
    else {
      // round ticks: 4 equal steps of a "nice" size that cover the data with a little air
      const pad = (hi - lo) * 0.08 || Math.abs(hi) * 0.05 || 1, a = lo - pad, b = hi + pad;
      const nice = (x) => { const p = Math.pow(10, Math.floor(Math.log10(x))); for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= x) return m * p; return 10 * p; };
      let step = nice((b - a) / 4);
      for (let i = 0; i < 6; i++) { lo = Math.floor(a / step) * step; hi = lo + 4 * step; if (hi >= b) break; step = nice(step * 1.01); }
    }
    const f = frame(host, height, hi, { yMin: lo, yFmt, ml: opts.ml || 50 });
    const t0 = xs[0], t1 = xs[xs.length - 1];
    const tr = logX ? (t) => Math.log(t) : (t) => t;
    const x = (t) => f.m.l + (t1 === t0 ? f.iw / 2 : ((tr(t) - tr(t0)) / (tr(t1) - tr(t0))) * f.iw);
    const xFmt = opts.xFmt || (numericX ? short : (t) => new Date(t).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }));
    // x ticks: up to ~6, never repeating a label
    const nT = Math.max(2, Math.min(6, Math.floor(f.iw / 80)));
    let lastLabel = '';
    for (let i = 0; i < nT; i++) {
      const t = numericX ? (logX ? Math.exp(Math.log(t0) + ((Math.log(t1) - Math.log(t0)) * i) / (nT - 1)) : t0 + ((t1 - t0) * i) / (nT - 1)) : xs[Math.round(((xs.length - 1) * i) / (nT - 1))];
      const label = xFmt(t); if (label === lastLabel) continue; lastLabel = label;
      const tx = el('text', { x: x(t), y: f.H - 6, 'text-anchor': i === 0 ? 'start' : i === nT - 1 ? 'end' : 'middle' }); tx.textContent = label; f.ax.appendChild(tx);
    }
    if (ref != null) f.svg.appendChild(el('line', { x1: f.m.l, x2: f.W - f.m.r, y1: f.y(ref), y2: f.y(ref), class: 'refline' }));
    if (band && band.pts.length > 1) {
      const b = [...band.pts].sort((a, c) => a.t - c.t);
      f.svg.appendChild(el('path', { d: 'M' + b.map((p) => `${x(p.t)},${f.y(p.hi)}`).join(' L') + ' L' + b.slice().reverse().map((p) => `${x(p.t)},${f.y(p.lo)}`).join(' L') + ' Z', fill: band.color || series[0].color, opacity: 0.12 }));
    }
    if (selT != null && selT >= t0 && selT <= t1) { const w = Math.max(8, Math.min(28, f.iw / Math.max(2, xs.length) / 2)); f.svg.appendChild(el('rect', { x: x(selT) - w / 2, y: f.m.t, width: w, height: f.ih, rx: 4, class: 'selband' })); }
    for (const s of series) {
      if (s.pts.length > 1) f.svg.appendChild(el('path', { d: 'M' + s.pts.map((p) => `${x(p.t).toFixed(1)},${f.y(p.v).toFixed(1)}`).join(' L'), fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
      if (s.pts.length <= 31) for (const p of s.pts) f.svg.appendChild(el('circle', { cx: x(p.t), cy: f.y(p.v), r: s.pts.length === 1 ? 4 : 2.5, fill: s.color, class: 'pt' }));
      const lp = s.pts[s.pts.length - 1];
      f.svg.appendChild(el('circle', { cx: x(lp.t), cy: f.y(lp.v), r: 4, fill: s.color, class: 'pt' }));
    }
    for (const mk of marks) {
      if (mk.t < t0 || mk.t > t1) continue;
      f.svg.appendChild(el('line', { x1: x(mk.t), x2: x(mk.t), y1: f.m.t, y2: f.m.t + f.ih, stroke: mk.color || 'var(--accent)', 'stroke-width': 1.5, 'stroke-dasharray': mk.dash ? '4 3' : null }));
      const right = x(mk.t) > f.W - f.m.r - 70;
      const lb = el('text', { x: x(mk.t) + (right ? -4 : 4), y: f.m.t + 11 + (mk.row || 0) * 13, class: 'mk', 'text-anchor': right ? 'end' : 'start' }); lb.textContent = mk.label; f.svg.appendChild(lb);
    }
    const cross = el('line', { y1: f.m.t, y2: f.m.t + f.ih, class: 'cross', opacity: 0 });
    const dots = series.map((s) => el('circle', { r: 4.5, fill: s.color, class: 'pt', opacity: 0 }));
    const hit = el('rect', { x: f.m.l, y: f.m.t, width: f.iw, height: f.ih, fill: 'transparent', class: 'hit' });
    f.svg.append(cross, ...dots, hit);
    let cur = -1;
    const at = (t) => series.map((s) => s.pts.find((p) => p.t === t) || null);
    const html = (t) => {
      const ps = at(t);
      if (opts.tipFor) return opts.tipFor(t, ps);
      return head(esc(numericX ? short(t) : new Date(t).toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' }))) +
        series.map((s, k) => (ps[k] ? row(s.color, yFmt(ps[k].v), esc(s.name || '')) + (ps[k].sub ? `<div class="tt-s">${ps[k].sub}</div>` : '') : '')).join('');
    };
    const setCur = (i, evt) => {
      cur = Math.max(0, Math.min(xs.length - 1, i));
      const t = xs[cur], ps = at(t);
      cross.setAttribute('x1', x(t)); cross.setAttribute('x2', x(t)); cross.setAttribute('opacity', 1);
      dots.forEach((d, k) => { if (ps[k]) { d.setAttribute('cx', x(t)); d.setAttribute('cy', f.y(ps[k].v)); d.setAttribute('opacity', 1); } else d.setAttribute('opacity', 0); });
      const h = html(t) + (onClick ? `<div class="tt-f">${selT === t ? 'clique para limpar' : 'clique para filtrar este dia'}</div>` : '');
      if (evt) showTip(evt, h); else { const r = f.svg.getBoundingClientRect(); const t2 = tip(); t2.innerHTML = h; t2.hidden = false; place(r.left + (x(t) / f.W) * r.width, r.top + 20); }
    };
    const nearest = (evt) => {
      const r = f.svg.getBoundingClientRect(), mx = ((evt.clientX - r.left) / r.width) * f.W;
      let bi = 0; xs.forEach((t, i) => { if (Math.abs(x(t) - mx) < Math.abs(x(xs[bi]) - mx)) bi = i; });
      return bi;
    };
    const clear = () => { hideTip(); cross.setAttribute('opacity', 0); dots.forEach((d) => d.setAttribute('opacity', 0)); };
    hit.setAttribute('tabindex', '0'); hit.setAttribute('role', onClick ? 'button' : 'img');
    hit.setAttribute('aria-label', (opts.aria || 'Gráfico de linha') + '. Use as setas para percorrer os pontos' + (onClick ? ' e Enter para filtrar.' : '.'));
    hit.addEventListener('pointermove', (e) => setCur(nearest(e), e));
    hit.addEventListener('pointerleave', clear);
    hit.addEventListener('focus', () => setCur(cur < 0 ? xs.length - 1 : cur));
    hit.addEventListener('blur', clear);
    hit.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') { e.preventDefault(); setCur(cur - 1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); setCur(cur + 1); }
      else if (onClick && (e.key === 'Enter' || e.key === ' ') && cur >= 0) { e.preventDefault(); hideTip(); onClick(xs[cur]); }
    });
    if (onClick) { hit.classList.add('clickable'); hit.addEventListener('click', (e) => { hideTip(); onClick(xs[nearest(e)]); }); }
  }

  /* legend: [{name, color, line?}] -> HTML (rect key for bars, line key for lines) */
  const legend = (items) => `<div class="legend">${items.map((s) => `<span><i class="${s.line ? 'ln' : ''}" style="background:${s.color}"></i>${esc(s.name)}</span>`).join('')}</div>`;

  window.Charts = { columns, hbars, lines, legend, short, niceMax, showTip, hideTip, row, head };
})();
