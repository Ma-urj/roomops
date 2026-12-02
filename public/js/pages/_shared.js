// Shared page components: device cards, command panels, telemetry, documents, run logs.
import { api, live } from '../api.js';
import { html, raw, icon, fmt, esc, statusBadge, catIcon, CAT_LABEL, toast, confirmDlg, empty, readFileAsDataUrl, formModal, $$ } from '../ui.js';

export const TELE_PRIMARY = ['input', 'volume', 'temperature_c', 'power_w', 'lamp_pct', 'call_status', 'registered', 'battery_pct', 'level_db', 'cpu_pct', 'disk_pct', 'people_count', 'co2_ppm', 'total_power_w', 'preset', 'scene', 'position', 'program', 'connected', 'sharing', 'poe_used_w', 'master_volume'];
const UNIT = { temperature_c: '°C', power_w: 'W', lamp_pct: '%', battery_pct: '%', level_db: 'dB', cpu_pct: '%', disk_pct: '%', co2_ppm: 'ppm', total_power_w: 'W', volume: '%', master_volume: '%', position: '%', poe_used_w: 'W', memory_pct: '%' };
const LABEL = { input: 'Input', volume: 'Vol', temperature_c: 'Temp', power_w: 'Power', lamp_pct: 'Lamp', call_status: 'Call', registered: 'Registered', battery_pct: 'Battery', level_db: 'Level', cpu_pct: 'CPU', disk_pct: 'Disk', people_count: 'People', co2_ppm: 'CO₂', total_power_w: 'Load', preset: 'Preset', scene: 'Scene', position: 'Open', program: 'Program', connected: 'Connected', sharing: 'Sharing', poe_used_w: 'PoE', master_volume: 'Vol' };

export function teleValue(v, key) {
  if (v === true) return 'Yes';
  if (v === false) return 'No';
  if (v == null || v === '') return '—';
  if (typeof v === 'number') return `${fmt.num(v, Math.abs(v) < 100 && v % 1 ? 1 : 0)}${UNIT[key] ? ` ${UNIT[key]}` : ''}`;
  if (typeof v === 'object') return JSON.stringify(v).slice(0, 40);
  return fmt.label(v);
}

export function quickTele(d, n = 3) {
  const s = d.state || {};
  return TELE_PRIMARY.filter((k) => s[k] !== undefined).slice(0, n).map((k) => html`<span>${LABEL[k] || k}: <strong>${teleValue(s[k], k)}</strong></span>`);
}

export function deviceCard(d) {
  const state = d.status === 'online' && d.power === 'off' ? 'standby' : d.status;
  return html`<a class="card dev-card" href="#/devices/${d.id}" data-dev="${d.id}">
    <div class="dc-head"><div class="dev-ico ${d.status === 'offline' ? 'offline' : d.power === 'on' && d.status === 'online' ? 'on' : ''}">${catIcon(d.category)}</div>
      <div style="min-width:0;flex:1"><div class="dc-name">${d.name}</div><div class="dc-model">${d.manufacturer} ${d.model}</div></div></div>
    <div class="row between">${statusBadge(d.status, d.power)}${d.open_alerts ? html`<span class="badge tone-critical subtle">${icon('bell', 'xs')}${d.open_alerts}</span>` : html`<span class="small muted">${state === 'offline' ? fmt.ago(d.status_since) : ''}</span>`}</div>
    <div class="dc-tele">${quickTele(d)}</div></a>`;
}

/** Apply live SSE updates to device cards rendered with deviceCard() within root. */
export function liveDeviceCards(root, ctx, devices) {
  const byId = new Map(devices.map((d) => [d.id, d]));
  ctx.on('devices', (items) => {
    for (const it of items) {
      const d = byId.get(it.id);
      if (!d) continue;
      const changed = d.status !== it.status || d.power !== it.power;
      Object.assign(d, it);
      const el = root.querySelector(`[data-dev="${it.id}"]`);
      if (!el) continue;
      if (changed) { const tmp = document.createElement('div'); tmp.innerHTML = String(deviceCard(d)); el.replaceWith(tmp.firstElementChild); }
      else { const t = el.querySelector('.dc-tele'); if (t) t.innerHTML = String(html`${quickTele(d)}`); }
    }
  });
}

/** Control panel for one device: one block per command with parameter inputs. */
export function commandPanel(d, commands, { compact = false } = {}) {
  if (!commands?.length) return html`<div class="muted small">This device is monitor-only (no control commands).</div>`;
  const s = d.state || {};
  return html`<div class="cmd-grid">${commands.map((c) => html`<div class="cmd" data-cmd-dev="${d.id}" data-cmd="${c.name}">
    <div class="cmd-label">${c.label}</div>
    ${c.params?.length ? html`<div class="row">${c.params.map((p) => p.type === 'enum'
      ? html`<select data-param="${p.name}" aria-label="${p.label}">${p.options.map((o) => html`<option ${String(s[p.name]) === o || String(s.preset) === o ? raw('selected') : ''}>${o}</option>`)}</select>`
      : p.type === 'number' ? html`<input type="number" data-param="${p.name}" min="${p.min}" max="${p.max}" value="${s.volume ?? s.master_volume ?? s.level ?? s.position ?? s.brightness ?? p.min}" aria-label="${p.label}" style="width:80px">`
        : html`<input data-param="${p.name}" placeholder="${p.label}" aria-label="${p.label}">`)}</div>` : ''}
    <button class="btn sm ${c.danger ? 'danger' : ''}" data-run>${icon(c.name.includes('power') || c.name === 'wake' || c.name === 'standby' ? 'power' : c.name === 'reboot' ? 'refresh' : 'play', 'sm')}${compact ? 'Run' : c.label}</button>
  </div>`)}</div>`;
}

export function bindCommands(root, onDone) {
  root.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-run]');
    if (!btn) return;
    const box = btn.closest('[data-cmd]');
    const devId = box.dataset.cmdDev;
    const command = box.dataset.cmd;
    const params = {};
    $$('[data-param]', box).forEach((i) => { params[i.dataset.param] = i.type === 'number' ? Number(i.value) : i.value; });
    if (btn.classList.contains('danger') && !(await confirmDlg(`Run "${box.querySelector('.cmd-label').textContent}" on this device?`, { danger: true, confirm: 'Run command' }))) return;
    btn.disabled = true;
    try {
      const r = await api.post(`/devices/${devId}/command`, { command, params });
      toast(r.message, 'success');
      onDone?.(r);
    } catch (ex) { toast(ex.message, 'error'); } finally { btn.disabled = false; }
  });
}

export function telemetryTiles(d, meta) {
  const s = d.state || {};
  const items = meta.filter((m) => s[m.key] !== undefined);
  if (!items.length) return empty('No telemetry reported', 'activity');
  return html`<div class="tele-grid">${items.map((m) => html`<div class="tele"><div class="tl">${m.label}</div><div class="tv" data-tele="${m.key}">${teleFmt(s[m.key], m)}</div></div>`)}</div>`;
}
export function teleFmt(v, m) {
  if (m.type === 'bool') return v ? 'Yes' : 'No';
  if (typeof v === 'number') return raw(`${esc(fmt.num(v, Math.abs(v) < 100 && v % 1 ? 1 : 0))}${m.unit ? `<small>${esc(m.unit)}</small>` : ''}`);
  if (typeof v === 'object') return '—';
  return fmt.label(v ?? '—');
}

// ---------- documents ----------
export async function documentsSection(el, entityType, entityId, ctx) {
  const docs = await api.get('/documents', { entity_type: entityType, entity_id: entityId });
  el.innerHTML = String(html`<div class="card"><div class="card-head"><h3>${icon('file', 'sm')}Documents & drawings</h3>
    ${ctx.can('technician') ? html`<label class="btn sm">${icon('upload', 'sm')}Upload<input type="file" hidden data-upload></label>` : ''}</div>
    <div class="body" style="padding:8px 0 0">${docs.length ? html`<div class="list">${docs.map((d) => html`<div class="list-item">${icon('file')}<div class="grow"><div class="title">${d.name}</div><div class="meta">${fmt.label(d.kind)} · ${fmt.bytes(d.size)} · ${d.uploaded_by} · ${fmt.date(d.created_at)}</div></div>
      <a class="btn sm ghost" href="/api/documents/${d.id}/download" title="Download">${icon('download', 'sm')}</a>
      ${ctx.can('manager') ? html`<button class="btn sm ghost" data-del-doc="${d.id}" title="Delete">${icon('trash', 'sm')}</button>` : ''}</div>`)}</div>`
    : empty('No documents yet. Upload as-built drawings, configuration files, manuals or warranty certificates.', 'file')}</div></div>`);
  el.querySelector('[data-upload]')?.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const v = await formModal({ title: `Upload ${file.name}`, fields: [{ name: 'kind', label: 'Document type', type: 'select', options: ['as-built', 'configuration', 'manual', 'warranty', 'photo', 'document'], full: true }], values: { kind: 'document' }, submitLabel: 'Upload' });
    if (!v) return;
    try {
      const data = await readFileAsDataUrl(file);
      await api.post('/documents', { entity_type: entityType, entity_id: entityId, name: file.name, mime: file.type, data, kind: v.kind });
      toast('Uploaded', 'success');
      documentsSection(el, entityType, entityId, ctx);
    } catch (ex) { toast(ex.message, 'error'); }
  });
  el.querySelectorAll('[data-del-doc]').forEach((b) => b.addEventListener('click', async () => {
    if (!(await confirmDlg('Delete this document permanently?', { danger: true, confirm: 'Delete' }))) return;
    await api.del(`/documents/${b.dataset.delDoc}`);
    documentsSection(el, entityType, entityId, ctx);
  }));
}

export function runLog(log = []) {
  if (!log.length) return html`<div class="muted small">No steps recorded.</div>`;
  return html`<div class="timeline">${log.map((l) => html`<div class="tl-item ${l.status}"><div class="row between"><span class="tl-head">${l.step}</span><span class="tl-time">${fmt.time(l.ts)}</span></div><div class="tl-body">${l.message}</div></div>`)}</div>`;
}

export function deviceLiveMerge(d) {
  const l = live.devices.get(d.id);
  return l ? { ...d, ...l } : d;
}

export const categoryOptions = Object.entries(CAT_LABEL).map(([value, label]) => ({ value, label }));
