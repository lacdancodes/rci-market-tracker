/* Tiny SVG charts: one series each, hover tooltips. No dependencies. */
(function () {
  const NS = 'http://www.w3.org/2000/svg';
  const tip = () => document.getElementById('tip');
  const el = (n, a = {}) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); return e; };
  const short = (v) => {
    const a = Math.abs(v);
    if (a >= 1e9) return (v / 1e9).toFixed(a >= 1e10 ? 0 : 1).replace('.0', '') + 'B';
    if (a >= 1e6) return (v / 1e6).toFixed(a >= 1e7 ? 0 : 1).replace('.0', '') + 'M';
    if (a >= 1e3) return (v / 1e3).toFixed(a >= 1e4 ? 0 : 1).replace('.0', '') + 'k';
    return String(Math.round(v));
  };
  function niceMax(v) {
    if (v <= 0) return 1;
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
    return 10 * p;
  }
  function showTip(evt, html) {
    const t = tip(); t.innerHTML = html; t.hidden = false;
    const w = t.offsetWidth, h = t.offsetHeight;
    let x = evt.clientX + 14, y = evt.clientY - h - 10;
    if (x + w > innerWidth - 8) x = evt.clientX - w - 14;
    if (y < 8) y = evt.clientY + 16;
    t.style.left = x + 'px'; t.style.top = y + 'px';
  }
  const hideTip = () => { tip().hidden = true; };

  function frame(host, H, yMax, yMin = 0, yFmt = short) {
    host.innerHTML = '';
    host.classList.add('chart');
    const W = Math.max(280, host.clientWidth || 600);
    const m = { l: 44, r: 10, t: 10, b: 22 };
    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, height: H });
    host.appendChild(svg);
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const y = (v) => m.t + ih - ((v - yMin) / (yMax - yMin || 1)) * ih;
    const g = el('g', { class: 'grid' }), ax = el('g', { class: 'axis' });
    for (let i = 0; i <= 4; i++) {
      const v = yMin + ((yMax - yMin) * i) / 4;
      g.appendChild(el('line', { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v) }));
      const tx = el('text', { x: m.l - 6, y: y(v) + 4, 'text-anchor': 'end' }); tx.textContent = yFmt(v); ax.appendChild(tx);
    }
    svg.append(g, ax);
    return { svg, W, H, m, iw, ih, y, ax };
  }

  /* data: [{label, v, tip}] - label shown on x axis (thinned) */
  function bars(host, data, { height = 200, color = 'var(--accent)' } = {}) {
    if (!data.length) { host.innerHTML = '<div class="empty">Sem dados ainda.</div>'; return; }
    const max = niceMax(Math.max(...data.map((d) => d.v), 0));
    const f = frame(host, height, max);
    const step = f.iw / data.length, bw = Math.max(2, Math.min(28, step - 2));
    const every = Math.ceil(data.length / Math.max(1, Math.floor(f.iw / 70)));
    data.forEach((d, i) => {
      const cx = f.m.l + step * i + step / 2;
      if (d.v > 0) {
        const top = f.y(d.v), base = f.y(0), h = Math.max(1, base - top), r = Math.min(4, bw / 2, h);
        f.svg.appendChild(el('path', { fill: color, d: `M${cx - bw / 2},${base} V${top + r} q0,-${r} ${r},-${r} H${cx + bw / 2 - r} q${r},0 ${r},${r} V${base} Z` }));
      }
      if (i % every === 0) { const t = el('text', { x: cx, y: f.H - 6, 'text-anchor': 'middle' }); t.textContent = d.label; f.ax.appendChild(t); }
      const hit = el('rect', { x: cx - step / 2, y: f.m.t, width: step, height: f.ih, fill: 'transparent' });
      hit.addEventListener('mousemove', (e) => showTip(e, d.tip || `<b>${d.label}</b><br>${short(d.v)}`));
      hit.addEventListener('mouseleave', hideTip);
      f.svg.appendChild(hit);
    });
  }

  /* points: [{t: ms, v, tip}] ; band (optional): [{t, lo, hi}] */
  function line(host, points, { height = 200, color = 'var(--accent)', band = null, fmtDate, numericX = false, marks = [], logX = false, yFmt = short, yMax: yFixed } = {}) {
    points = points.filter((p) => p.v != null).sort((a, b) => a.t - b.t);
    if (!points.length) { host.innerHTML = '<div class="empty">Sem dados ainda.</div>'; return; }
    const vals = points.map((p) => p.v).concat(band ? band.flatMap((b) => [b.lo, b.hi]) : []);
    const max = yFixed || niceMax(Math.max(...vals)), min = 0;
    const f = frame(host, height, max, min, yFmt);
    const t0 = Math.min(...points.map((p) => p.t), ...(band || []).map((b) => b.t)), t1 = Math.max(...points.map((p) => p.t), ...(band || []).map((b) => b.t));
    const span = t1 - t0 || 1;
    const tr = logX ? (t) => Math.log(t) : (t) => t;
    const x = (t) => f.m.l + (t1 === t0 ? f.iw / 2 : ((tr(t) - tr(t0)) / (tr(t1) - tr(t0) || 1)) * f.iw);
    const fd = fmtDate || (numericX ? short : (t) => new Date(t).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }));
    const ticks = !numericX && t1 - t0 < 864e5 ? [] : [0, 1, 2, 3, 4];
    const tickAt = (i) => (logX ? Math.exp(Math.log(t0) + ((Math.log(t1) - Math.log(t0)) * i) / 4) : t0 + (span * i) / 4);
    if (!ticks.length) { const tx = el('text', { x: f.m.l + f.iw / 2, y: f.H - 6, 'text-anchor': 'middle' }); tx.textContent = fd(t0); f.ax.appendChild(tx); }
    let lastLabel = '';
    for (const i of ticks) {
      const t = tickAt(i), label = fd(t);
      if (label === lastLabel) continue;
      lastLabel = label;
      const tx = el('text', { x: x(t), y: f.H - 6, 'text-anchor': i === 0 ? 'start' : i === 4 ? 'end' : 'middle' }); tx.textContent = label; f.ax.appendChild(tx);
    }
    if (band && band.length > 1) {
      const b = [...band].sort((a, c) => a.t - c.t);
      const d = 'M' + b.map((p) => `${x(p.t)},${f.y(p.hi)}`).join(' L') + ' L' + b.slice().reverse().map((p) => `${x(p.t)},${f.y(p.lo)}`).join(' L') + ' Z';
      f.svg.appendChild(el('path', { d, fill: color, opacity: 0.16 }));
    }
    if (points.length > 1) f.svg.appendChild(el('path', { d: 'M' + points.map((p) => `${x(p.t)},${f.y(p.v)}`).join(' L'), fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linejoin': 'round' }));
    points.forEach((p) => f.svg.appendChild(el('circle', { cx: x(p.t), cy: f.y(p.v), r: points.length > 40 ? 0 : 3, fill: color })));
    for (const mk of marks) {
      if (mk.t < t0 || mk.t > t1) continue;
      f.svg.appendChild(el('line', { x1: x(mk.t), x2: x(mk.t), y1: f.m.t, y2: f.m.t + f.ih, stroke: mk.color || 'var(--gold)', 'stroke-width': 1.5, 'stroke-dasharray': mk.dash ? '4 3' : '' }));
      const lb = el('text', { x: x(mk.t) + 4, y: f.m.t + 11 + (mk.row || 0) * 13, fill: mk.color || 'var(--gold)', 'font-size': 11 }); lb.textContent = mk.label; f.svg.appendChild(lb);
    }
    const cross = el('line', { y1: f.m.t, y2: f.m.t + f.ih, stroke: 'var(--ink2)', 'stroke-width': 1, opacity: 0 });
    const dot = el('circle', { r: 5, fill: color, stroke: 'var(--bg)', 'stroke-width': 2, opacity: 0 });
    const hit = el('rect', { x: f.m.l, y: f.m.t, width: f.iw, height: f.ih, fill: 'transparent' });
    f.svg.append(cross, dot, hit);
    hit.addEventListener('mousemove', (e) => {
      const r = f.svg.getBoundingClientRect();
      const mx = ((e.clientX - r.left) / r.width) * f.W;
      let best = points[0];
      for (const p of points) if (Math.abs(x(p.t) - mx) < Math.abs(x(best.t) - mx)) best = p;
      cross.setAttribute('x1', x(best.t)); cross.setAttribute('x2', x(best.t)); cross.setAttribute('opacity', 0.5);
      dot.setAttribute('cx', x(best.t)); dot.setAttribute('cy', f.y(best.v)); dot.setAttribute('opacity', 1);
      showTip(e, best.tip || `<b>${fd(best.t)}</b><br>${short(best.v)}`);
    });
    hit.addEventListener('mouseleave', () => { hideTip(); cross.setAttribute('opacity', 0); dot.setAttribute('opacity', 0); });
  }

  window.Charts = { bars, line, short };
})();
