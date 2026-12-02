// Dependency-free SVG charts: line/area, columns (stacked), donut, heatmap, sparkline, horizontal bars.
// Charts are emitted as placeholders and rendered at the container's real pixel width on hydrate,
// then re-rendered on resize. Hover tooltips use textContent (labels are data).
import { raw, esc, fmt } from './ui.js';

const registry = new Map();
let seq = 0;
const SLOT = (i) => `var(--s${(i % 8) + 1})`;

export function chart(type, spec) {
  const id = `ch${++seq}`;
  registry.set(id, { type, spec });
  const legend = spec.legend !== false && legendItems(type, spec);
  return raw(`<div class="chart-box"><div class="chart" data-chart="${id}" style="height:${spec.height || 220}px" role="img" aria-label="${esc(spec.ariaLabel || spec.title || 'Chart')}"></div>${legend || ''}</div>`);
}

function legendItems(type, spec) {
  let items = [];
  if (type === 'line' || type === 'bars') {
    if ((spec.series || []).length < 2) return '';
    items = spec.series.map((s, i) => ({ label: s.name, color: s.color || SLOT(i), shape: type === 'line' ? 'line' : 'rect' }));
  } else if (type === 'donut') return '';
  else return '';
  return `<div class="legend">${items.map((it) => `<span class="lg-item"><span class="lg-key ${it.shape}" style="--c:${it.color}"></span>${esc(it.label)}</span>`).join('')}</div>`;
}

const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver((entries) => {
  for (const e of entries) { const el = e.target; if (el._chart && Math.abs((el._w || 0) - el.clientWidth) > 4) draw(el); }
}) : null;

export function hydrateCharts(root = document) {
  root.querySelectorAll('[data-chart]').forEach((el) => {
    if (el._chart) return;
    const entry = registry.get(el.dataset.chart);
    if (!entry) return;
    registry.delete(el.dataset.chart);
    el._chart = entry;
    draw(el);
    ro?.observe(el);
  });
}

function draw(el) {
  const { type, spec } = el._chart;
  const W = Math.max(120, el.clientWidth);
  const H = el.clientHeight || spec.height || 220;
  el._w = W;
  const r = RENDER[type](spec, W, H);
  el.innerHTML = r.svg;
  r.bind?.(el);
}

// ---------- tooltip ----------
let tip;
function tipEl() {
  if (!tip) { tip = document.createElement('div'); tip.className = 'chart-tip'; tip.setAttribute('role', 'tooltip'); document.body.appendChild(tip); }
  return tip;
}
function showTip(evt, title, rows) {
  const t = tipEl();
  t.replaceChildren();
  if (title) { const h = document.createElement('div'); h.className = 'tip-title'; h.textContent = title; t.appendChild(h); }
  for (const r of rows) {
    const row = document.createElement('div'); row.className = 'tip-row';
    if (r.color) { const k = document.createElement('span'); k.className = 'tip-key'; k.style.setProperty('--c', r.color); row.appendChild(k); }
    const v = document.createElement('strong'); v.textContent = r.value; row.appendChild(v);
    if (r.label) { const l = document.createElement('span'); l.className = 'tip-label'; l.textContent = r.label; row.appendChild(l); }
    t.appendChild(row);
  }
  t.classList.add('show');
  const pad = 14;
  const rect = t.getBoundingClientRect();
  let x = evt.clientX + pad; let y = evt.clientY + pad;
  if (x + rect.width > window.innerWidth - 8) x = evt.clientX - rect.width - pad;
  if (y + rect.height > window.innerHeight - 8) y = evt.clientY - rect.height - pad;
  t.style.transform = `translate(${Math.max(4, x)}px, ${Math.max(4, y)}px)`;
}
export function hideTip() { tip?.classList.remove('show'); }

// ---------- scales ----------
function niceTicks(min, max, count = 4) {
  if (min === max) { max = min + 1; }
  const span = max - min;
  const step0 = span / count;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const norm = step0 / mag;
  const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return ticks;
}
const tickFmt = (v) => (Math.abs(v) >= 10000 ? fmt.compact(v) : fmt.num(v, Math.abs(v) < 10 && v % 1 ? 1 : 0));
const textW = (s) => String(s).length * 6.4;

function axes({ W, H, m, ticks, y, xLabels, xPos, yFormat }) {
  let s = '';
  for (const t of ticks) {
    const yy = y(t);
    s += `<line x1="${m.l}" x2="${W - m.r}" y1="${yy}" y2="${yy}" class="grid ${t === 0 ? 'base' : ''}"/>`;
    s += `<text x="${m.l - 8}" y="${yy + 3.5}" class="axis-t" text-anchor="end">${esc((yFormat || tickFmt)(t))}</text>`;
  }
  const n = xLabels.length;
  const maxLabels = Math.max(2, Math.floor((W - m.l - m.r) / 70));
  const every = Math.max(1, Math.ceil(n / maxLabels));
  xLabels.forEach((lb, i) => {
    if (i % every !== 0 && i !== n - 1) return;
    if (i !== n - 1 && n - 1 - i < every * 0.6) return;
    s += `<text x="${xPos(i)}" y="${H - 6}" class="axis-t" text-anchor="middle">${esc(lb)}</text>`;
  });
  return s;
}

// ---------- renderers ----------
const RENDER = {
  line(spec, W, H) {
    const series = spec.series || [];
    const n = spec.labels.length;
    const vals = series.flatMap((s) => s.values.filter((v) => v != null));
    let min = spec.yMin ?? Math.min(0, ...vals);
    let max = spec.yMax ?? Math.max(...vals, 1);
    const ticks = niceTicks(min, max, spec.ticks || 4);
    min = Math.min(min, ticks[0]); max = Math.max(max, ticks[ticks.length - 1]);
    const yLab = ticks.map((t) => (spec.yFormat || tickFmt)(t));
    const m = { l: Math.max(28, ...yLab.map(textW)) + 12, r: 14, t: 10, b: 24 };
    const x = (i) => m.l + (n <= 1 ? (W - m.l - m.r) / 2 : (i / (n - 1)) * (W - m.l - m.r));
    const y = (v) => m.t + (1 - (v - min) / (max - min || 1)) * (H - m.t - m.b);
    const xLabels = spec.labels.map((l) => (spec.xFormat ? spec.xFormat(l) : l));
    let s = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`;
    s += axes({ W, H, m, ticks, y, xLabels, xPos: x, yFormat: spec.yFormat });
    if (spec.bands) for (const b of spec.bands) {
      const i = spec.labels.indexOf(b);
      if (i < 0) continue;
      const half = n > 1 ? (W - m.l - m.r) / (n - 1) / 2 : 10;
      s += `<rect x="${x(i) - half}" y="${m.t}" width="${half * 2}" height="${H - m.t - m.b}" class="band"/>`;
    }
    series.forEach((se, si) => {
      const color = se.color || SLOT(si);
      const pts = se.values.map((v, i) => (v == null ? null : [x(i), y(v)]));
      const segs = [];
      let cur = [];
      pts.forEach((p) => { if (p) cur.push(p); else if (cur.length) { segs.push(cur); cur = []; } });
      if (cur.length) segs.push(cur);
      for (const seg of segs) {
        const d = seg.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('');
        if (spec.area || series.length === 1) s += `<path d="${d}L${seg[seg.length - 1][0].toFixed(1)},${y(Math.max(min, 0))}L${seg[0][0].toFixed(1)},${y(Math.max(min, 0))}Z" fill="${color}" opacity="${spec.area === false ? 0 : 0.1}"/>`;
        s += `<path d="${d}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
      }
      const lastI = se.values.map((v, i) => (v == null ? -1 : i)).filter((i) => i >= 0).pop();
      if (lastI != null && lastI >= 0) s += `<circle cx="${x(lastI)}" cy="${y(se.values[lastI])}" r="4" fill="${color}" class="ring"/>`;
    });
    s += `<g class="hover" style="display:none"><line class="crosshair" y1="${m.t}" y2="${H - m.b}"/>${series.map((se, si) => `<circle r="4" class="ring" fill="${se.color || SLOT(si)}" data-s="${si}"/>`).join('')}</g>`;
    s += `<rect x="${m.l}" y="${m.t}" width="${W - m.l - m.r}" height="${H - m.t - m.b}" fill="transparent" class="hit"/></svg>`;
    return {
      svg: s,
      bind(el) {
        const svg = el.querySelector('svg');
        const g = svg.querySelector('.hover');
        const hit = svg.querySelector('.hit');
        hit.addEventListener('pointermove', (e) => {
          const rect = svg.getBoundingClientRect();
          const px = e.clientX - rect.left;
          const i = Math.max(0, Math.min(n - 1, Math.round(((px - m.l) / (W - m.l - m.r)) * (n - 1))));
          g.style.display = '';
          g.querySelector('line').setAttribute('x1', x(i)); g.querySelector('line').setAttribute('x2', x(i));
          g.querySelectorAll('circle').forEach((c) => {
            const v = series[c.dataset.s].values[i];
            c.style.display = v == null ? 'none' : '';
            if (v != null) { c.setAttribute('cx', x(i)); c.setAttribute('cy', y(v)); }
          });
          showTip(e, spec.tipTitle ? spec.tipTitle(spec.labels[i]) : xLabels[i], series.map((se, si) => ({ color: se.color || SLOT(si), label: series.length > 1 ? se.name : (se.name || ''), value: se.values[i] == null ? '—' : (spec.valueFormat || spec.yFormat || ((v) => fmt.num(v, 1)))(se.values[i]) })));
        });
        hit.addEventListener('pointerleave', () => { g.style.display = 'none'; hideTip(); });
      },
    };
  },

  bars(spec, W, H) {
    const series = spec.series || [];
    const n = spec.labels.length;
    const totals = spec.labels.map((_, i) => series.reduce((a, se) => a + (se.values[i] || 0), 0));
    const ticks = niceTicks(0, Math.max(...totals, spec.yMax || 1), spec.ticks || 4);
    const max = ticks[ticks.length - 1];
    const yLab = ticks.map((t) => (spec.yFormat || tickFmt)(t));
    const m = { l: Math.max(28, ...yLab.map(textW)) + 12, r: 10, t: 10, b: 24 };
    const band = (W - m.l - m.r) / n;
    const bw = Math.min(24, Math.max(3, band * 0.62));
    const x = (i) => m.l + band * i + band / 2;
    const y = (v) => m.t + (1 - v / (max || 1)) * (H - m.t - m.b);
    const xLabels = spec.labels.map((l) => (spec.xFormat ? spec.xFormat(l) : l));
    let s = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`;
    s += axes({ W, H, m, ticks, y, xLabels, xPos: x, yFormat: spec.yFormat });
    for (let i = 0; i < n; i++) {
      let acc = 0;
      const top = series.map((se, si) => ((se.values[i] || 0) > 0 ? si : -1)).filter((v) => v >= 0).pop();
      s += `<g class="col" data-i="${i}"><rect x="${x(i) - band / 2}" y="${m.t}" width="${band}" height="${H - m.t - m.b}" class="col-hit" fill="transparent"/>`;
      series.forEach((se, si) => {
        const v = se.values[i] || 0;
        if (v <= 0) return;
        const y0 = y(acc); const y1 = y(acc + v);
        acc += v;
        const gap = si > 0 ? 2 : 0;
        const h = Math.max(1, y0 - y1 - gap);
        const color = se.color || (spec.colorFor ? spec.colorFor(i, si) : SLOT(si));
        s += si === top ? `<path d="${roundedTop(x(i) - bw / 2, y1, bw, h, Math.min(4, h, bw / 2))}" fill="${color}" class="bar"/>` : `<rect x="${x(i) - bw / 2}" y="${y1}" width="${bw}" height="${h}" fill="${color}" class="bar"/>`;
      });
      s += '</g>';
    }
    s += '</svg>';
    return {
      svg: s,
      bind(el) {
        el.querySelectorAll('.col').forEach((g) => {
          const i = Number(g.dataset.i);
          g.addEventListener('pointermove', (e) => {
            g.classList.add('on');
            const rows = series.map((se, si) => ({ color: se.color || (spec.colorFor ? spec.colorFor(i, si) : SLOT(si)), label: se.name, value: (spec.valueFormat || spec.yFormat || fmt.num)(se.values[i] || 0) }));
            if (series.length > 1 && spec.showTotal !== false) rows.push({ label: 'Total', value: (spec.valueFormat || spec.yFormat || fmt.num)(totals[i]) });
            showTip(e, spec.tipTitle ? spec.tipTitle(spec.labels[i]) : xLabels[i], rows);
          });
          g.addEventListener('pointerleave', () => { g.classList.remove('on'); hideTip(); });
          if (spec.onClick) g.addEventListener('click', () => spec.onClick(i));
        });
      },
    };
  },

  donut(spec, W, H) {
    const items = (spec.items || []).filter((it) => it.value > 0);
    const total = items.reduce((a, it) => a + it.value, 0) || 1;
    const size = Math.min(H, W * (spec.legendRight === false ? 1 : 0.45));
    const r = size / 2 - 4; const ir = r * 0.66;
    const cx = size / 2 + 2; const cy = H / 2;
    let a0 = -Math.PI / 2;
    let s = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`;
    items.forEach((it, i) => {
      const a1 = a0 + (it.value / total) * Math.PI * 2;
      const color = it.color || SLOT(i);
      s += `<path d="${arc(cx, cy, r, ir, a0, a1)}" fill="${color}" class="seg" data-i="${i}" stroke="var(--surface)" stroke-width="2"/>`;
      a0 = a1;
    });
    if (!items.length) s += `<circle cx="${cx}" cy="${cy}" r="${(r + ir) / 2}" fill="none" stroke="var(--grid)" stroke-width="${r - ir}"/>`;
    if (spec.center) {
      s += `<text x="${cx}" y="${cy + 2}" text-anchor="middle" class="donut-v">${esc(spec.center.value)}</text>`;
      s += `<text x="${cx}" y="${cy + 20}" text-anchor="middle" class="donut-l">${esc(spec.center.label || '')}</text>`;
    }
    if (spec.legendRight !== false) {
      const lx = size + 22;
      const rowH = Math.min(24, (H - 8) / Math.max(1, (spec.items || []).length));
      const y0 = cy - (rowH * (spec.items || []).length) / 2 + rowH / 2;
      (spec.items || []).forEach((it, i) => {
        const yy = y0 + i * rowH;
        const color = it.color || SLOT(items.indexOf(it) >= 0 ? items.indexOf(it) : i);
        s += `<rect x="${lx}" y="${yy - 5}" width="10" height="10" rx="2" fill="${color}"/>`;
        s += `<text x="${lx + 16}" y="${yy + 4}" class="lg-t">${esc(it.label)}</text>`;
        s += `<text x="${W - 4}" y="${yy + 4}" class="lg-v" text-anchor="end">${esc(spec.format ? spec.format(it.value) : fmt.num(it.value))}</text>`;
      });
    }
    s += '</svg>';
    return {
      svg: s,
      bind(el) {
        el.querySelectorAll('.seg').forEach((p) => {
          const it = items[Number(p.dataset.i)];
          p.addEventListener('pointermove', (e) => { p.classList.add('on'); showTip(e, it.label, [{ color: it.color || SLOT(Number(p.dataset.i)), value: `${spec.format ? spec.format(it.value) : fmt.num(it.value)}`, label: `${Math.round((it.value / total) * 100)}%` }]); });
          p.addEventListener('pointerleave', () => { p.classList.remove('on'); hideTip(); });
        });
      },
    };
  },

  heatmap(spec, W, H) {
    const rows = spec.rows; const cols = spec.cols;
    const m = { l: Math.max(...rows.map(textW)) + 10, r: 4, t: 4, b: 22 };
    const cw = (W - m.l - m.r) / cols.length;
    const chh = (H - m.t - m.b) / rows.length;
    const max = Math.max(...spec.values.flat(), 0.0001);
    const ramp = ['var(--seq-1)', 'var(--seq-2)', 'var(--seq-3)', 'var(--seq-4)', 'var(--seq-5)', 'var(--seq-6)', 'var(--seq-7)'];
    let s = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`;
    rows.forEach((rl, ri) => {
      s += `<text x="${m.l - 8}" y="${m.t + ri * chh + chh / 2 + 4}" class="axis-t" text-anchor="end">${esc(rl)}</text>`;
      cols.forEach((_, ci) => {
        const v = spec.values[ri][ci] || 0;
        const step = v <= 0 ? -1 : Math.min(6, Math.floor((v / max) * 6.999));
        s += `<rect x="${m.l + ci * cw + 1}" y="${m.t + ri * chh + 1}" width="${Math.max(1, cw - 2)}" height="${Math.max(1, chh - 2)}" rx="2" fill="${step < 0 ? 'var(--grid)' : ramp[step]}" class="cell" data-r="${ri}" data-c="${ci}"/>`;
      });
    });
    const every = Math.ceil(cols.length / Math.max(2, Math.floor((W - m.l) / 34)));
    cols.forEach((cl, ci) => { if (ci % every === 0) s += `<text x="${m.l + ci * cw + cw / 2}" y="${H - 6}" class="axis-t" text-anchor="middle">${esc(cl)}</text>`; });
    s += '</svg>';
    return {
      svg: s,
      bind(el) {
        el.querySelectorAll('.cell').forEach((c) => {
          c.addEventListener('pointermove', (e) => { c.classList.add('on'); const r = Number(c.dataset.r); const ci = Number(c.dataset.c); showTip(e, `${rows[r]} ${cols[ci]}`, [{ value: (spec.format || fmt.num)(spec.values[r][ci] || 0), label: spec.valueLabel || '' }]); });
          c.addEventListener('pointerleave', () => { c.classList.remove('on'); hideTip(); });
        });
      },
    };
  },
};

function roundedTop(x, y, w, h, r) {
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}
function arc(cx, cy, r, ir, a0, a1) {
  if (a1 - a0 >= Math.PI * 2 - 1e-6) a1 = a0 + Math.PI * 2 - 1e-4;
  const large = a1 - a0 > Math.PI ? 1 : 0;
  const p = (rad, a) => `${(cx + rad * Math.cos(a)).toFixed(2)},${(cy + rad * Math.sin(a)).toFixed(2)}`;
  return `M${p(r, a0)}A${r},${r} 0 ${large} 1 ${p(r, a1)}L${p(ir, a1)}A${ir},${ir} 0 ${large} 0 ${p(ir, a0)}Z`;
}

/** Static sparkline (no hover) — for KPI tiles. */
export function sparkline(values, { color = 'var(--accent)', height = 28 } = {}) {
  const v = values.filter((x) => x != null);
  if (v.length < 2) return raw('');
  const min = Math.min(...v); const max = Math.max(...v);
  const pts = values.map((x, i) => (x == null ? null : `${((i / (values.length - 1)) * 100).toFixed(2)},${(28 - ((x - min) / (max - min || 1)) * 24 - 2).toFixed(2)}`)).filter(Boolean);
  return raw(`<svg class="spark" viewBox="0 0 100 28" preserveAspectRatio="none" style="height:${height}px" aria-hidden="true"><polyline points="${pts.join(' ')}" fill="none" stroke="${color}" stroke-width="1.6" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg>`);
}

/** Horizontal bar list (HTML) with direct value labels. items: [{label, value, href, sub}] */
export function hbars(items, { format = (v) => fmt.num(v), max, color = 'var(--s1)', empty = 'No data' } = {}) {
  if (!items.length) return raw(`<div class="muted small">${esc(empty)}</div>`);
  const mx = max ?? Math.max(...items.map((i) => i.value), 1);
  return raw(`<div class="hbars">${items.map((it) => `<div class="hbar">
    <div class="hbar-label">${it.href ? `<a href="${esc(it.href)}">${esc(it.label)}</a>` : esc(it.label)}${it.sub ? `<span class="muted"> · ${esc(it.sub)}</span>` : ''}</div>
    <div class="hbar-track"><span style="width:${Math.max(1.5, (it.value / mx) * 100)}%;background:${it.color || color}"></span></div>
    <div class="hbar-val">${esc(format(it.value))}</div></div>`).join('')}</div>`);
}

/** Thin segmented bar: one whole split into parts. parts: [{label, value, color}] */
export function segbar(parts, { height = 8 } = {}) {
  const total = parts.reduce((a, p) => a + p.value, 0) || 1;
  return raw(`<div class="segbar" style="height:${height}px" role="img" aria-label="${esc(parts.map((p) => `${p.label} ${p.value}`).join(', '))}">${parts.filter((p) => p.value > 0).map((p) => `<span title="${esc(`${p.label}: ${p.value}`)}" style="flex:${p.value / total};background:${p.color}"></span>`).join('')}</div>`);
}
