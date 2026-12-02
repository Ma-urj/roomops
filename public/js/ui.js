// UI kit: safe HTML templating, formatters, badges, modals, forms, toasts, tables.
import { ICONS } from './icons.js';

export class SafeHtml { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new SafeHtml(String(s ?? ''));
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function fmtVal(v) {
  if (v instanceof SafeHtml) return v.s;
  if (Array.isArray(v)) return v.map(fmtVal).join('');
  if (v == null || v === false) return '';
  return esc(v);
}
/** Tagged template: interpolations are escaped unless wrapped with raw()/html``. */
export function html(strings, ...vals) {
  let out = '';
  strings.forEach((s, i) => { out += s + (i < vals.length ? fmtVal(vals[i]) : ''); });
  return new SafeHtml(out);
}
export const icon = (name, cls = '') => raw(`<svg class="ico ${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ICONS.dot}</svg>`);

export function $(sel, root = document) { return root.querySelector(sel); }
export function $$(sel, root = document) { return [...root.querySelectorAll(sel)]; }
export function delegate(root, type, selector, fn, opts) {
  root.addEventListener(type, (e) => {
    const t = e.target.closest(selector);
    if (t && root.contains(t)) fn(e, t);
  }, opts);
}

// ---------- formatting ----------
export const fmt = {
  num: (n, d = 0) => (n == null || isNaN(n) ? '—' : Number(n).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: 0 })),
  compact: (n) => (n == null ? '—' : Math.abs(n) >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : Math.abs(n) >= 1e4 ? (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K' : Number(n).toLocaleString(undefined, { maximumFractionDigits: 1 })),
  pct: (n, d = 0) => (n == null ? '—' : `${Number(n).toFixed(d)}%`),
  money: (n, cur = 'USD') => (n == null ? '—' : new Intl.NumberFormat(undefined, { style: 'currency', currency: cur, maximumFractionDigits: 0 }).format(n)),
  time: (ts) => (ts ? new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—'),
  date: (ts) => (ts ? new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) : '—'),
  dateShort: (d) => { if (!d) return ''; const x = typeof d === 'string' ? new Date(d + 'T00:00:00') : new Date(d); return x.toLocaleDateString([], { month: 'short', day: 'numeric' }); },
  datetime: (ts) => (ts ? new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'),
  ago(ts) {
    if (!ts) return '—';
    const s = Math.round((Date.now() - ts) / 1000);
    if (s < 0) return fmt.until(ts);
    if (s < 45) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)}m ago`;
    if (s < 86400) return `${Math.round(s / 3600)}h ago`;
    return `${Math.round(s / 86400)}d ago`;
  },
  until(ts) {
    const s = Math.round((ts - Date.now()) / 1000);
    if (s <= 0) return 'now';
    if (s < 3600) return `in ${Math.max(1, Math.round(s / 60))}m`;
    if (s < 86400) return `in ${Math.round(s / 3600)}h`;
    return `in ${Math.round(s / 86400)}d`;
  },
  dur(ms) {
    if (ms == null) return '—';
    const m = ms / 60000;
    if (m < 1) return `${Math.round(ms / 1000)}s`;
    if (m < 60) return `${Math.round(m)} min`;
    if (m < 1440) return `${(m / 60).toFixed(1).replace(/\.0$/, '')} h`;
    return `${(m / 1440).toFixed(1).replace(/\.0$/, '')} d`;
  },
  mins: (m) => (m == null ? '—' : m < 60 ? `${Math.round(m)} min` : `${(m / 60).toFixed(1).replace(/\.0$/, '')} h`),
  title: (s) => String(s ?? '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
  label: (s) => { const t = String(s ?? '').replace(/_/g, ' '); return t.charAt(0).toUpperCase() + t.slice(1); },
  bytes: (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`),
};

// ---------- badges ----------
const STATUS = { online: ['good', 'Online'], offline: ['critical', 'Offline'], rebooting: ['warning', 'Rebooting'], updating: ['info', 'Updating'], standby: ['neutral', 'Standby'], restarting: ['warning', 'Restarting'] };
export function statusBadge(status, power) {
  const key = status === 'online' && power === 'off' ? 'standby' : status;
  const [tone, label] = STATUS[key] || ['neutral', fmt.label(status)];
  return html`<span class="badge tone-${tone}"><span class="dot"></span>${label}</span>`;
}
const SEV = { critical: ['critical', 'octagon'], major: ['serious', 'triangle'], warning: ['warning', 'triangle'], info: ['info', 'info'] };
export function sevBadge(sev) {
  const [tone, ic] = SEV[sev] || ['neutral', 'info'];
  return html`<span class="badge tone-${tone}">${icon(ic, 'sm')}${fmt.label(sev)}</span>`;
}
export function healthBadge(h) {
  const m = { healthy: ['good', 'check', 'Healthy'], warning: ['warning', 'triangle', 'Attention'], critical: ['critical', 'octagon', 'Critical'] }[h] || ['neutral', 'dot', h];
  return html`<span class="badge tone-${m[0]}">${icon(m[1], 'sm')}${m[2]}</span>`;
}
export function readyBadge(s, score) {
  const m = { ready: ['good', 'check', 'Ready'], degraded: ['warning', 'triangle', 'Degraded'], not_ready: ['critical', 'octagon', 'Not ready'] }[s] || ['neutral', 'dot', 'Untested'];
  return html`<span class="badge tone-${m[0]}">${icon(m[1], 'sm')}${m[2]}${score != null && s ? html`<span class="badge-sub">${score}%</span>` : ''}</span>`;
}
export function prioBadge(p) {
  const tone = { critical: 'critical', high: 'serious', medium: 'warning', low: 'neutral' }[p] || 'neutral';
  return html`<span class="badge tone-${tone} subtle">${fmt.label(p)}</span>`;
}
export function ticketStatus(s) {
  const tone = { new: 'info', in_progress: 'accent', on_hold: 'warning', resolved: 'good', closed: 'neutral' }[s] || 'neutral';
  return html`<span class="badge tone-${tone} subtle">${fmt.label(s)}</span>`;
}
export function runBadge(s) {
  const tone = { success: 'good', running: 'info', partial: 'warning', failed: 'critical' }[s] || 'neutral';
  return html`<span class="badge tone-${tone} subtle">${s === 'running' ? html`<span class="spin"></span>` : ''}${fmt.label(s || 'never')}</span>`;
}
export function alertStatus(s) {
  const tone = { open: 'critical', acknowledged: 'warning', resolved: 'good' }[s] || 'neutral';
  return html`<span class="badge tone-${tone} subtle">${fmt.label(s)}</span>`;
}
export const CAT_ICON = { display: 'monitor', projector: 'projector', camera: 'camera', microphone: 'mic', dsp: 'sliders', codec: 'video', controller: 'cpu', touch_panel: 'tablet',
  switcher: 'shuffle', pdu: 'plug', pc: 'pc', usb: 'usb', network_switch: 'network', lighting: 'bulb', shades: 'blinds', occupancy_sensor: 'users', amplifier: 'speaker', wireless_presentation: 'cast' };
export const catIcon = (c, cls = '') => icon(CAT_ICON[c] || 'cpu', cls);
export const CAT_LABEL = { display: 'Display', projector: 'Projector', camera: 'Camera', microphone: 'Microphone', dsp: 'Audio DSP', codec: 'Video conferencing', controller: 'Control processor',
  touch_panel: 'Touch panel', switcher: 'Matrix switcher', pdu: 'Power (PDU)', pc: 'Room PC', usb: 'USB peripheral', network_switch: 'Network switch', lighting: 'Lighting', shades: 'Shades',
  occupancy_sensor: 'Occupancy sensor', amplifier: 'Amplifier', wireless_presentation: 'Wireless presentation' };
export const ROOM_TYPES = ['huddle', 'conference', 'boardroom', 'classroom', 'lecture', 'training', 'telehealth', 'auditorium'];

// ---------- feedback ----------
export function toast(msg, type = 'info', ms = 3800) {
  let host = $('#toasts');
  if (!host) { host = document.createElement('div'); host.id = 'toasts'; host.setAttribute('aria-live', 'polite'); document.body.appendChild(host); }
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.innerHTML = `${icon(type === 'error' ? 'octagon' : type === 'success' ? 'check' : type === 'warning' ? 'triangle' : 'info')}<span></span>`;
  el.querySelector('span').textContent = msg;
  host.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 300); }, ms);
}

/** Open a modal. body: html string/SafeHtml. Returns {el, close, done(promise)}. */
export function modal({ title, body, actions = [], wide = false, onMount }) {
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  wrap.innerHTML = String(html`<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${title}">
    <div class="modal-head"><h3>${title}</h3><button class="icon-btn" data-close aria-label="Close">${icon('x')}</button></div>
    <div class="modal-body">${raw(body)}</div>
    ${actions.length ? html`<div class="modal-foot">${actions.map((a, i) => html`<button class="btn ${a.kind || (i === actions.length - 1 ? 'primary' : '')}" data-idx="${i}">${a.label}</button>`)}</div>` : ''}
  </div>`);
  document.body.appendChild(wrap);
  let resolve;
  const done = new Promise((r) => { resolve = r; });
  const close = (v) => { wrap.classList.remove('show'); setTimeout(() => wrap.remove(), 150); document.removeEventListener('keydown', onKey); resolve(v); };
  const onKey = (e) => { if (e.key === 'Escape') close(null); };
  document.addEventListener('keydown', onKey);
  wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) close(null); });
  wrap.querySelector('[data-close]').onclick = () => close(null);
  wrap.querySelectorAll('[data-idx]').forEach((b) => {
    b.onclick = async () => {
      const a = actions[Number(b.dataset.idx)];
      if (!a.onClick) return close(a.value ?? null);
      b.disabled = true;
      try { const r = await a.onClick(wrap); if (r !== false) close(r ?? a.value ?? true); } catch (e) { toast(e.message, 'error'); } finally { b.disabled = false; }
    };
  });
  requestAnimationFrame(() => { wrap.classList.add('show'); (wrap.querySelector('input,select,textarea') || wrap.querySelector('.btn.primary'))?.focus(); });
  onMount?.(wrap);
  return { el: wrap, close, done };
}

export function confirmDlg(message, { title = 'Are you sure?', confirm = 'Confirm', danger = false } = {}) {
  return modal({ title, body: html`<p>${message}</p>`, actions: [{ label: 'Cancel', value: false, kind: 'ghost' }, { label: confirm, value: true, kind: danger ? 'danger' : 'primary' }] }).done;
}

/** Form field rendering. */
export function field(f, value) {
  const id = `f_${f.name}`;
  const v = value ?? f.value ?? '';
  const req = f.required ? raw(' required') : '';
  let input;
  switch (f.type) {
    case 'select':
      input = html`<select id="${id}" name="${f.name}"${req}>${f.placeholder ? html`<option value="">${f.placeholder}</option>` : ''}${(f.options || []).map((o) => {
        const ov = typeof o === 'object' ? o.value : o; const ol = typeof o === 'object' ? o.label : fmt.label(o);
        return html`<option value="${ov}" ${String(ov) === String(v) ? raw('selected') : ''}>${ol}</option>`;
      })}</select>`; break;
    case 'multiselect': {
      const sel = new Set((Array.isArray(v) ? v : []).map(String));
      input = html`<div class="chips-select" data-multi="${f.name}">${(f.options || []).map((o) => {
        const ov = typeof o === 'object' ? o.value : o; const ol = typeof o === 'object' ? o.label : fmt.label(o);
        return html`<label class="chip-check"><input type="checkbox" value="${ov}" ${sel.has(String(ov)) ? raw('checked') : ''}><span>${ol}</span></label>`;
      })}</div>`; break;
    }
    case 'textarea': input = html`<textarea id="${id}" name="${f.name}" rows="${f.rows || 4}" placeholder="${f.placeholder || ''}"${req}>${v}</textarea>`; break;
    case 'json': input = html`<textarea id="${id}" name="${f.name}" rows="${f.rows || 10}" class="mono" data-json="1">${typeof v === 'string' ? v : JSON.stringify(v ?? {}, null, 2)}</textarea>`; break;
    case 'checkbox': input = html`<label class="switch"><input type="checkbox" id="${id}" name="${f.name}" ${v ? raw('checked') : ''}><span class="slider"></span><span class="switch-label">${f.checkLabel || ''}</span></label>`; break;
    default: input = html`<input id="${id}" name="${f.name}" type="${f.type || 'text'}" value="${v}" placeholder="${f.placeholder || ''}" ${f.step ? raw(`step="${f.step}"`) : ''} ${f.min != null ? raw(`min="${f.min}"`) : ''} ${f.max != null ? raw(`max="${f.max}"`) : ''} autocomplete="${f.autocomplete || 'off'}"${req}>`;
  }
  return html`<div class="field ${f.full ? 'full' : ''}" ${f.showIf ? raw(`data-show-if="${esc(f.showIf)}"`) : ''}><label for="${id}">${f.label}${f.required ? raw('<span class="req">*</span>') : ''}</label>${input}${f.help ? html`<div class="help">${f.help}</div>` : ''}</div>`;
}

export function readForm(root, fields) {
  const out = {};
  for (const f of fields) {
    if (f.type === 'multiselect') { out[f.name] = $$(`[data-multi="${f.name}"] input:checked`, root).map((i) => i.value); continue; }
    const el = root.querySelector(`[name="${f.name}"]`);
    if (!el) continue;
    if (f.type === 'checkbox') out[f.name] = el.checked;
    else if (f.type === 'number') out[f.name] = el.value === '' ? null : Number(el.value);
    else if (f.type === 'json') { try { out[f.name] = JSON.parse(el.value || '{}'); } catch { throw new Error(`${f.label}: invalid JSON`); } }
    else out[f.name] = el.value;
    if (f.required && (out[f.name] === '' || out[f.name] == null)) throw new Error(`${f.label} is required`);
  }
  return out;
}

/** Modal form; resolves to submitted values (after onSubmit succeeds) or null. */
export function formModal({ title, fields, values = {}, submitLabel = 'Save', onSubmit, wide = false, intro }) {
  const body = html`${intro ? html`<p class="muted">${intro}</p>` : ''}<form class="form-grid" onsubmit="return false">${fields.map((f) => field(f, values[f.name]))}</form>`;
  const m = modal({
    title, body, wide,
    actions: [{ label: 'Cancel', kind: 'ghost', value: null }, {
      label: submitLabel, onClick: async (el) => {
        const v = readForm(el, fields);
        if (onSubmit) { const r = await onSubmit(v); return r === undefined ? v : r; }
        return v;
      },
    }],
    onMount: (el) => {
      const sync = () => $$('[data-show-if]', el).forEach((d) => {
        const [k, val] = d.dataset.showIf.split('=');
        const src = el.querySelector(`[name="${k}"]`);
        d.style.display = src && val.split('|').includes(src.value) ? '' : 'none';
      });
      el.addEventListener('change', sync); sync();
      el.querySelector('form').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); el.querySelector('.modal-foot .btn:last-child').click(); } });
    },
  });
  return m.done;
}

// ---------- layout helpers ----------
export function empty(msg, ic = 'inbox', action) {
  return html`<div class="empty">${icon(ic, 'lg')}<p>${msg}</p>${action || ''}</div>`;
}
export function pageHeader(title, sub, actions = '') {
  return html`<div class="page-head"><div><h1>${title}</h1>${sub ? html`<p class="sub">${sub}</p>` : ''}</div><div class="page-actions">${actions}</div></div>`;
}
export function tabs(items, active, param = 'tab') {
  return html`<nav class="tabs" role="tablist">${items.map((t) => html`<a role="tab" class="tab ${t.key === active ? 'active' : ''}" href="${tabHref(param, t.key)}">${t.icon ? icon(t.icon, 'sm') : ''}${t.label}${t.count != null ? html`<span class="count">${t.count}</span>` : ''}</a>`)}</nav>`;
}
function tabHref(param, key) {
  const [path, q] = location.hash.slice(1).split('?');
  const sp = new URLSearchParams(q || '');
  sp.set(param, key);
  return `#${path || '/'}?${sp}`;
}
export function kpi({ label, value, sub, tone, href, ic, spark, delta }) {
  const inner = html`<div class="kpi-label">${ic ? icon(ic, 'sm') : ''}${label}</div><div class="kpi-value ${tone ? 'tone-text-' + tone : ''}">${value}</div>
    ${delta ? html`<div class="kpi-delta ${delta.good ? 'up-good' : 'up-bad'}">${delta.text}</div>` : ''}${sub ? html`<div class="kpi-sub">${sub}</div>` : ''}${spark || ''}`;
  return href ? html`<a class="kpi card" href="${href}">${inner}</a>` : html`<div class="kpi card">${inner}</div>`;
}
export function meter(pct, tone = 'accent') {
  const p = Math.max(0, Math.min(100, pct || 0));
  return html`<div class="meter tone-${tone}" role="meter" aria-valuenow="${Math.round(p)}" aria-valuemin="0" aria-valuemax="100"><span style="width:${p}%"></span></div>`;
}
export function kv(pairs) {
  return html`<dl class="kv">${pairs.filter(Boolean).map(([k, v]) => html`<dt>${k}</dt><dd>${v ?? '—'}</dd>`)}</dl>`;
}

/**
 * Interactive table with sorting, text filter and optional row selection.
 * columns: [{key, label, render(row), sort(row) , align, width, className}]
 */
export function mountTable(container, { columns, rows, rowHref, selectable = false, empty: emptyMsg = 'No results', filterText = '', onSelect, pageSize = 100, initialSort }) {
  const state = { sortKey: initialSort?.key ?? null, dir: initialSort?.dir ?? 1, selected: new Set(), page: 0, filter: filterText.toLowerCase() };
  const searchable = (r) => columns.map((c) => (c.search ? c.search(r) : r[c.key])).join(' ').toLowerCase();
  function view() {
    let data = rows;
    if (state.filter) data = data.filter((r) => searchable(r).includes(state.filter));
    if (state.sortKey) {
      const col = columns.find((c) => c.key === state.sortKey);
      const val = (r) => (col?.sort ? col.sort(r) : r[state.sortKey]);
      data = [...data].sort((a, b) => { const x = val(a); const y = val(b); return (x == null) - (y == null) || (x > y ? 1 : x < y ? -1 : 0) * state.dir; });
    }
    return data;
  }
  function render() {
    const data = view();
    const pages = Math.max(1, Math.ceil(data.length / pageSize));
    state.page = Math.min(state.page, pages - 1);
    const slice = data.slice(state.page * pageSize, (state.page + 1) * pageSize);
    const allSel = slice.length && slice.every((r) => state.selected.has(r.id));
    container.innerHTML = String(html`<div class="table-wrap"><table class="table">
      <thead><tr>${selectable ? html`<th class="sel"><input type="checkbox" data-selall ${allSel ? raw('checked') : ''} aria-label="Select all"></th>` : ''}${columns.map((c) => html`<th class="${c.align || ''} ${c.sortable === false ? '' : 'sortable'} ${state.sortKey === c.key ? 'sorted' : ''}" data-sort="${c.key}" style="${c.width ? `width:${c.width}` : ''}">${c.label}${state.sortKey === c.key ? icon(state.dir > 0 ? 'chevron-up' : 'chevron-down', 'xs') : ''}</th>`)}</tr></thead>
      <tbody>${slice.length ? slice.map((r) => html`<tr class="${rowHref ? 'link' : ''} ${state.selected.has(r.id) ? 'selected' : ''}" ${rowHref ? raw(`data-href="${esc(rowHref(r))}"`) : ''} data-id="${r.id}">
        ${selectable ? html`<td class="sel"><input type="checkbox" data-sel="${r.id}" ${state.selected.has(r.id) ? raw('checked') : ''} aria-label="Select row"></td>` : ''}
        ${columns.map((c) => html`<td class="${c.align || ''} ${c.className || ''}">${c.render ? c.render(r) : r[c.key] ?? '—'}</td>`)}</tr>`)
    : html`<tr><td colspan="${columns.length + (selectable ? 1 : 0)}" class="empty-row">${emptyMsg}</td></tr>`}</tbody></table></div>
      ${pages > 1 ? html`<div class="pager"><span class="muted">${data.length} rows</span><button class="btn sm ghost" data-page="-1" ${state.page === 0 ? raw('disabled') : ''}>Prev</button><span>${state.page + 1} / ${pages}</span><button class="btn sm ghost" data-page="1" ${state.page >= pages - 1 ? raw('disabled') : ''}>Next</button></div>` : ''}`);
  }
  container.onclick = (e) => {
    const th = e.target.closest('th[data-sort]');
    if (th && th.classList.contains('sortable')) { const k = th.dataset.sort; state.dir = state.sortKey === k ? -state.dir : 1; state.sortKey = k; render(); return; }
    const pg = e.target.closest('[data-page]');
    if (pg) { state.page += Number(pg.dataset.page); render(); return; }
    if (e.target.matches('[data-selall]')) {
      const data = view().slice(state.page * pageSize, (state.page + 1) * pageSize);
      if (e.target.checked) data.forEach((r) => state.selected.add(r.id)); else data.forEach((r) => state.selected.delete(r.id));
      render(); onSelect?.([...state.selected]); return;
    }
    if (e.target.matches('[data-sel]')) {
      const id = isNaN(e.target.dataset.sel) ? e.target.dataset.sel : Number(e.target.dataset.sel);
      if (e.target.checked) state.selected.add(id); else state.selected.delete(id);
      e.target.closest('tr').classList.toggle('selected', e.target.checked);
      onSelect?.([...state.selected]); return;
    }
    if (e.target.closest('a,button,input,select,label')) return;
    const tr = e.target.closest('tr[data-href]');
    if (tr) location.hash = tr.dataset.href.replace(/^#/, '');
  };
  render();
  return {
    setRows(r) { rows = r; render(); },
    setFilter(f) { state.filter = String(f || '').toLowerCase(); state.page = 0; render(); },
    clearSelection() { state.selected.clear(); render(); onSelect?.([]); },
    get selected() { return [...state.selected]; },
    render,
  };
}

export function debounce(fn, ms = 250) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export function downloadUrl(url) {
  const a = document.createElement('a');
  a.href = url; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove();
}

export function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(file); });
}

/** Lightweight markdown → safe HTML (bold, italics, code, lists, line breaks). */
export function md(text) {
  const lines = esc(text).split('\n');
  let out = ''; let inList = false;
  for (const ln of lines) {
    const li = ln.match(/^\s*[-*]\s+(.*)$/);
    if (li) { if (!inList) { out += '<ul>'; inList = true; } out += `<li>${inline(li[1])}</li>`; continue; }
    if (inList) { out += '</ul>'; inList = false; }
    if (/^#{1,3}\s/.test(ln)) out += `<p><strong>${inline(ln.replace(/^#+\s/, ''))}</strong></p>`;
    else if (ln.trim()) out += `<p>${inline(ln)}</p>`;
  }
  if (inList) out += '</ul>';
  return raw(out);
  function inline(s) { return s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*])\*(?!\s)(.+?)\*/g, '$1<em>$2</em>').replace(/_(.+?)_/g, '<em>$1</em>').replace(/`(.+?)`/g, '<code>$1</code>'); }
}
