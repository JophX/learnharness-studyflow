/* WarRoom Academy: charts. A line chart with crosshair tooltips, and horizontal bars. */
(function () {
'use strict';
const C = window.Course;
const { h, s } = C;
const chart = C.chart = {};

document.head.appendChild(h('style', null,
  '.hb{display:flex;flex-direction:column;gap:5px;margin:8px 0}' +
  '.hb-row{display:grid;grid-template-columns:minmax(70px,var(--hbl,140px)) minmax(0,1fr) auto;gap:10px;align-items:center;font-size:13px;color:var(--ink-2);border-radius:4px}' +
  '.hb-row:hover{background:var(--surface-2)}' +
  '.hb-l{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
  '.hb-t{height:12px;position:relative}' +
  '.hb-t i{position:absolute;left:0;top:0;bottom:0;border-radius:0 4px 4px 0;min-width:1px;transition:width .2s}' +
  '.hb-v{font:500 12.5px var(--mono);color:var(--ink);font-variant-numeric:tabular-nums;min-width:52px;text-align:right}' +
  '.hb-row.hl .hb-l{color:var(--ink);font-weight:600}'));

function nice(lo, hi, n) {
  if (!(hi > lo)) hi = lo + 1;
  const raw = (hi - lo) / Math.max(1, n);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const e = raw / mag;
  const step = (e >= 7.5 ? 10 : e >= 3.5 ? 5 : e >= 1.5 ? 2 : 1) * mag;
  return { step, lo: Math.floor(lo / step + 1e-9) * step, hi: Math.ceil(hi / step - 1e-9) * step };
}
function ticks(lo, hi, step) {
  const out = [];
  for (let t = lo; t <= hi + step * 1e-6; t += step) out.push(+t.toFixed(10));
  return out;
}
const defFmt = (v) => {
  const a = Math.abs(v);
  if (a !== 0 && (a >= 1e5 || a < 1e-3)) return v.toExponential(1);
  return String(+v.toPrecision(4));
};
chart.fmt = defFmt;

/* o: {series:[{name, color, data:[[x,y]...], dash, dots}], xLabel, yLabel, logY, xMin, xMax, yMin, yMax,
       height, fmtX, fmtY, xTicks (an array, or a function of the plot width that returns one), endLabels,
       hlines:[{y,label}], vlines:[{x,label}], aria} */
chart.line = function (host, o) {
  const wrap = h('div', { class: 'chart' });
  const legend = h('div', { class: 'legend' });
  const tip = h('div', { class: 'tip' });
  tip.hidden = true;
  host.append(legend, wrap);
  wrap.append(tip);
  let svg = null, series = o.series || [];
  const fx = o.fmtX || defFmt, fy = o.fmtY || defFmt;

  function draw() {
    const W = Math.max(260, wrap.clientWidth || 600), H = o.height || 240;
    const endL = o.endLabels !== false && series.length > 1;
    const ml = 52, mr = endL ? 92 : 16, mt = o.yLabel ? 22 : 10, mb = o.xLabel ? 40 : 26;
    const pw = W - ml - mr, ph = H - mt - mb;
    let xs = [], ys = [];
    for (const se of series) for (const [x, y] of se.data) { if (isFinite(x)) xs.push(x); if (isFinite(y) && (!o.logY || y > 0)) ys.push(y); }
    for (const l of (o.hlines || [])) ys.push(l.y);
    let x0 = o.xMin != null ? o.xMin : Math.min(...xs), x1 = o.xMax != null ? o.xMax : Math.max(...xs);
    if (!isFinite(x0) || !isFinite(x1)) { x0 = 0; x1 = 1; }
    if (x1 === x0) x1 = x0 + 1;
    let yT, Y;
    if (o.logY) {
      let a = o.yMin != null ? Math.log10(o.yMin) : Math.floor(Math.log10(Math.min(...ys)));
      let b = o.yMax != null ? Math.log10(o.yMax) : Math.ceil(Math.log10(Math.max(...ys)));
      if (!isFinite(a) || !isFinite(b)) { a = 0; b = 1; }
      if (b <= a) b = a + 1;
      yT = []; for (let k = Math.ceil(a); k <= Math.floor(b); k++) yT.push(Math.pow(10, k));
      Y = (v) => mt + ph - ph * (Math.log10(Math.max(v, Math.pow(10, a))) - a) / (b - a);
    } else {
      let a = o.yMin != null ? o.yMin : Math.min(...ys), b = o.yMax != null ? o.yMax : Math.max(...ys);
      if (!isFinite(a) || !isFinite(b)) { a = 0; b = 1; }
      const nn = nice(a, b, 5);
      if (o.yMin == null) a = nn.lo;
      if (o.yMax == null) b = nn.hi;
      if (b <= a) b = a + 1;
      yT = ticks(nice(a, b, 5).lo, b, nice(a, b, 5).step).filter((t) => t >= a - 1e-9);
      Y = (v) => mt + ph - ph * (C.clamp(v, a - (b - a), b + (b - a)) - a) / (b - a);
    }
    const X = (v) => ml + pw * (v - x0) / (x1 - x0);
    const xn = nice(x0, x1, Math.max(2, Math.floor(pw / 90)));
    const xTk = typeof o.xTicks === 'function' ? o.xTicks(pw) : o.xTicks;
    const xT = xTk ? xTk.filter((t) => t >= x0 - 1e-9 && t <= x1 + 1e-9) : ticks(xn.lo, x1, xn.step).filter((t) => t >= x0 - 1e-9);

    const g = s('svg', { viewBox: '0 0 ' + W + ' ' + H, height: H, role: 'img', 'aria-label': o.aria || o.yLabel || 'chart' });
    const grid = s('g', { class: 'grid' });
    for (const t of yT) {
      grid.append(s('line', { x1: ml, x2: ml + pw, y1: Y(t), y2: Y(t) }));
      g.append(s('text', { x: ml - 6, y: Y(t) + 4, 'text-anchor': 'end' }, o.logY ? (t >= 1e4 || t < 1e-2 ? '1e' + Math.round(Math.log10(t)) : String(t)) : fy(t)));
    }
    g.prepend(grid);
    g.append(s('line', { class: 'baseline', x1: ml, x2: ml + pw, y1: mt + ph, y2: mt + ph }));
    for (const t of xT) g.append(s('text', { x: X(t), y: mt + ph + 16, 'text-anchor': 'middle' }, fx(t)));
    if (o.xLabel) g.append(s('text', { class: 'axl', x: ml + pw / 2, y: H - 6, 'text-anchor': 'middle' }, o.xLabel));
    if (o.yLabel) g.append(s('text', { class: 'axl', x: ml - 46, y: 12 }, o.yLabel));
    for (const l of (o.hlines || [])) {
      g.append(s('line', { x1: ml, x2: ml + pw, y1: Y(l.y), y2: Y(l.y), style: 'stroke:var(--muted);stroke-width:1;stroke-dasharray:4 4' }));
      if (l.label) g.append(s('text', { x: ml + 4, y: Y(l.y) - 5, class: 'dl' }, l.label));
    }
    for (const l of (o.vlines || [])) {
      if (l.x < x0 || l.x > x1) continue;
      g.append(s('line', { x1: X(l.x), x2: X(l.x), y1: mt, y2: mt + ph, style: 'stroke:var(--muted);stroke-width:1;stroke-dasharray:4 4' }));
      if (l.label) g.append(s('text', { x: X(l.x) + 4, y: mt + 11, class: 'dl' }, l.label));
    }
    const ends = [];
    for (const se of series) {
      const pts = se.data.filter(([x, y]) => isFinite(x) && isFinite(y) && (!o.logY || y > 0) && x >= x0 && x <= x1);
      if (!pts.length) continue;
      let d = '';
      pts.forEach(([x, y], i) => { d += (i ? 'L' : 'M') + X(x).toFixed(1) + ',' + Y(y).toFixed(1); });
      g.append(s('path', { d, style: 'fill:none;stroke:' + se.color + ';stroke-width:2;stroke-linejoin:round;stroke-linecap:round' + (se.dash ? ';stroke-dasharray:' + se.dash : '') }));
      if (se.dots) for (const [x, y] of pts) g.append(s('circle', { cx: X(x), cy: Y(y), r: 3.5, style: 'fill:' + se.color + ';stroke:var(--surface);stroke-width:1.5' }));
      const [lx, ly] = pts[pts.length - 1];
      ends.push({ y: Y(ly), x: X(lx), name: se.name, color: se.color });
    }
    if (endL) {
      ends.sort((a, b) => a.y - b.y);
      for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 14) ends[i].y = ends[i - 1].y + 14;
      for (const e of ends) g.append(s('text', { class: 'dl', x: ml + pw + 8, y: e.y + 4 }, e.name));
    }
    const cross = s('line', { y1: mt, y2: mt + ph, style: 'stroke:var(--line-2);stroke-width:1', visibility: 'hidden' });
    const dots = s('g');
    const hit = s('rect', { x: ml, y: mt, width: pw, height: ph, style: 'fill:transparent;cursor:crosshair' });
    g.append(cross, dots, hit);
    const move = (ev) => {
      const r = g.getBoundingClientRect();
      const px = (ev.clientX - r.left) * W / r.width;
      const xv = x0 + (px - ml) / pw * (x1 - x0);
      dots.innerHTML = '';
      const rows = [];
      let cx = null;
      for (const se of series) {
        const dd = se.data;
        if (!dd.length) continue;
        let lo = 0, hi = dd.length - 1;
        while (hi - lo > 1) { const m = (lo + hi) >> 1; if (dd[m][0] < xv) lo = m; else hi = m; }
        const p = Math.abs(dd[lo][0] - xv) <= Math.abs(dd[hi][0] - xv) ? dd[lo] : dd[hi];
        if (!isFinite(p[1]) || (o.logY && p[1] <= 0)) continue;
        if (cx == null) cx = p[0];
        dots.append(s('circle', { cx: X(p[0]), cy: Y(p[1]), r: 4, style: 'fill:' + se.color + ';stroke:var(--surface);stroke-width:2' }));
        rows.push('<div><span class="sw" style="background:' + se.color + '"></span>' + C.esc(se.name || '') + ' <b>' + fy(p[1]) + '</b></div>');
      }
      if (cx == null) return leave();
      cross.setAttribute('x1', X(cx)); cross.setAttribute('x2', X(cx)); cross.setAttribute('visibility', 'visible');
      tip.innerHTML = '<div class="muted">' + C.esc(o.xLabel || 'x') + ' ' + fx(cx) + '</div>' + rows.join('');
      tip.hidden = false;
      const tx = C.clamp(X(cx) * r.width / W, 90, r.width - 90);
      tip.style.left = tx + 'px';
      tip.style.top = Math.max(40, (ev.clientY - r.top)) + 'px';
    };
    const leave = () => { tip.hidden = true; dots.innerHTML = ''; cross.setAttribute('visibility', 'hidden'); };
    hit.addEventListener('pointermove', move);
    hit.addEventListener('pointerdown', move);
    hit.addEventListener('pointerleave', leave);
    if (svg) svg.replaceWith(g); else wrap.prepend(g);
    svg = g;
    legend.innerHTML = '';
    legend.hidden = series.length < 2;
    for (const se of series) legend.append(h('span', null, h('i', { style: 'background:' + se.color }), se.name || ''));
  }
  let last = 0;
  if ('ResizeObserver' in window) new ResizeObserver(() => { const w = wrap.clientWidth; if (w && w !== last) { last = w; draw(); } }).observe(wrap);
  draw();
  return { set(ser, extra) { series = ser; if (extra) Object.assign(o, extra); draw(); }, el: wrap };
};

/* Horizontal bars. rows: [{label, value, color, text, hl, title}]. o: {max, labelWidth, fmt} */
chart.hbars = function (host, o) {
  o = o || {};
  const box = h('div', { class: 'hb' });
  if (o.labelWidth) box.style.setProperty('--hbl', o.labelWidth + 'px');
  host.append(box);
  function set(rows, max) {
    const m = max || o.max || Math.max(1e-12, ...rows.map((r) => Math.abs(r.value)));
    box.innerHTML = '';
    for (const r of rows) {
      const w = C.clamp(100 * Math.abs(r.value) / m, 0, 100);
      box.append(h('div', { class: 'hb-row' + (r.hl ? ' hl' : ''), title: r.title || (r.label + ': ' + (r.text != null ? r.text : r.value)) },
        h('span', { class: 'hb-l', html: r.label }),
        h('span', { class: 'hb-t' }, h('i', { style: 'width:' + w.toFixed(2) + '%;background:' + (r.color || 'var(--s1)') })),
        h('span', { class: 'hb-v' }, r.text != null ? r.text : (o.fmt || defFmt)(r.value))));
    }
  }
  return { set, el: box };
};
})();
