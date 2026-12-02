// Alerts console and alert-rule management.
import { api } from '../api.js';
import { html, raw, icon, fmt, pageHeader, tabs, sevBadge, alertStatus, mountTable, debounce, toast, confirmDlg, formModal, CAT_LABEL, empty } from '../ui.js';
import { refreshCounts } from '../app.js';

const METRICS = {
  display: ['temperature_c', 'power_w', 'volume', 'signal'], projector: ['lamp_pct', 'temperature_c', 'filter_hours', 'power_w'], camera: ['temperature_c', 'privacy', 'streaming'],
  microphone: ['battery_pct', 'level_db', 'rf_db', 'mute'], dsp: ['temperature_c', 'master_volume', 'mute'], codec: ['registered', 'cpu_pct', 'temperature_c', 'peripherals', 'call_status'],
  controller: ['program', 'cpu_pct', 'memory_pct', 'temperature_c'], touch_panel: ['brightness'], switcher: ['temperature_c', 'fan_rpm'], pdu: ['total_power_w', 'current_a', 'temperature_c'],
  pc: ['disk_pct', 'cpu_pct', 'memory_pct', 'uptime_h'], usb: ['connected'], network_switch: ['poe_used_w', 'cpu_pct', 'temperature_c'], lighting: ['level'], shades: ['position'],
  occupancy_sensor: ['co2_ppm', 'temperature_c', 'humidity_pct', 'people_count'], amplifier: ['protect', 'temperature_c', 'power_w'], wireless_presentation: ['clients', 'sharing'],
};
const ALL_METRICS = [...new Set(Object.values(METRICS).flat())];

export default {
  async render(el, ctx) {
    const tab = ctx.query.tab || 'active';
    el.innerHTML = String(html`${pageHeader('Alerts', 'Real-time faults and threshold breaches across every room and device', html`<a class="btn" href="${api.exportUrl('alerts')}">${icon('download', 'sm')}Export 90 days</a>`)}
      ${tabs([{ key: 'active', label: 'Active', icon: 'bell' }, { key: 'resolved', label: 'Resolved', icon: 'check' }, { key: 'rules', label: 'Alert rules', icon: 'sliders' }], tab)}<div id="body"></div>`);
    const body = el.querySelector('#body');
    if (tab === 'rules') return rules(body, ctx);
    return list(body, ctx, tab);
  },
};

async function list(body, ctx, tab) {
  const st = { severity: ctx.query.severity || '', q: '' };
  body.innerHTML = String(html`<div class="toolbar">
      <input type="search" id="q" placeholder="Filter alerts…" style="width:240px" aria-label="Filter alerts">
      <div class="btn-group" id="sev">${['', 'critical', 'major', 'warning', 'info'].map((s) => html`<button class="btn sm ${st.severity === s ? 'on' : ''}" data-sev="${s}">${s ? fmt.label(s) : 'All'}</button>`)}</div>
      <span class="grow"></span><span class="muted small" id="count"></span></div>
    <div id="bulk"></div><div class="card" id="tbl"></div>`);
  let rows = await api.get('/alerts', { status: tab === 'resolved' ? 'resolved' : 'active', limit: 500 });
  const filtered = () => rows.filter((a) => !st.severity || a.severity === st.severity);
  const bulk = (ids) => {
    body.querySelector('#bulk').innerHTML = ids.length && tab === 'active' && ctx.can('technician') ? String(html`<div class="bulkbar"><strong>${ids.length} selected</strong><span class="grow"></span><button class="btn sm" data-bulk="acknowledge">Acknowledge</button><button class="btn sm" data-bulk="resolve">Resolve</button></div>`) : '';
  };
  const table = mountTable(body.querySelector('#tbl'), {
    rows: filtered(), selectable: tab === 'active' && ctx.can('technician'), rowHref: (a) => `#/alerts/${a.id}`, onSelect: bulk, pageSize: 60,
    empty: tab === 'active' ? 'No active alerts — everything is healthy.' : 'No resolved alerts',
    columns: [
      { key: 'severity', label: 'Severity', render: (a) => sevBadge(a.severity), sort: (a) => ({ critical: 0, major: 1, warning: 2, info: 3 }[a.severity]) },
      { key: 'title', label: 'Alert', search: (a) => `${a.title} ${a.message} ${a.room_name} ${a.org_name}`, render: (a) => html`<div class="cell-main">${a.title}</div><div class="cell-sub">${a.message}</div>` },
      { key: 'room_name', label: 'Location', render: (a) => html`${a.room_name ? html`<a class="link" href="#/rooms/${a.room_id}">${a.room_name}</a>` : '—'}<div class="cell-sub">${a.site_name || ''}${ctx.me.user.org_id ? '' : ` · ${a.org_name || ''}`}</div>` },
      { key: 'status', label: 'Status', render: (a) => html`${alertStatus(a.status)}${a.assignee_name ? html`<div class="cell-sub">${a.assignee_name}</div>` : ''}` },
      { key: 'ticket_number', label: 'Ticket', render: (a) => (a.ticket_id ? html`<a class="link" href="#/tickets/${a.ticket_id}">${a.ticket_number}</a>` : html`<span class="muted">—</span>`) },
      tab === 'resolved' ? { key: 'resolved_at', label: 'Resolved', render: (a) => html`${fmt.datetime(a.resolved_at)}<div class="cell-sub">${a.resolved_by} · ${fmt.dur(a.resolved_at - a.created_at)}</div>` }
        : { key: 'created_at', label: 'Raised', render: (a) => html`<span title="${fmt.datetime(a.created_at)}">${fmt.ago(a.created_at)}</span>` },
      ...(tab === 'active' && ctx.can('technician') ? [{ key: '_act', label: '', sortable: false, align: 'right', render: (a) => html`<div class="row" style="justify-content:flex-end">${a.status === 'open' ? html`<button class="btn xs" data-ack="${a.id}">Ack</button>` : ''}<button class="btn xs ghost" data-resolve="${a.id}">Resolve</button></div>` }] : []),
    ],
  });
  const count = () => { body.querySelector('#count').textContent = `${filtered().length} alerts`; };
  count();
  body.querySelector('#q').addEventListener('input', debounce((e) => table.setFilter(e.target.value), 150));
  body.querySelector('#sev').addEventListener('click', (e) => {
    const b = e.target.closest('[data-sev]'); if (!b) return;
    st.severity = b.dataset.sev; body.querySelectorAll('[data-sev]').forEach((x) => x.classList.toggle('on', x === b)); table.setRows(filtered()); count();
  });
  body.addEventListener('click', async (e) => {
    try {
      const ack = e.target.closest('[data-ack]')?.dataset.ack;
      const res = e.target.closest('[data-resolve]')?.dataset.resolve;
      const bk = e.target.closest('[data-bulk]')?.dataset.bulk;
      if (ack) { await api.post(`/alerts/${ack}/acknowledge`); toast('Acknowledged', 'success'); }
      else if (res) {
        const v = await formModal({ title: 'Resolve alert', fields: [{ name: 'resolution', label: 'Resolution note', type: 'textarea', full: true, placeholder: 'What fixed it?' }], submitLabel: 'Resolve' });
        if (!v) return;
        await api.post(`/alerts/${res}/resolve`, v); toast('Resolved', 'success');
      } else if (bk) { const r = await api.post('/alerts/bulk', { ids: table.selected, action: bk }); toast(`${r.updated} alert(s) updated`, 'success'); table.clearSelection(); }
      else return;
      reload(); refreshCounts();
    } catch (ex) { toast(ex.message, 'error'); }
  });
  const reload = debounce(async () => { rows = await api.get('/alerts', { status: tab === 'resolved' ? 'resolved' : 'active', limit: 500 }); if (!table.selected.length) { table.setRows(filtered()); count(); } }, 700);
  ctx.on('alert', reload);
}

async function rules(body, ctx) {
  const [rows, orgs] = await Promise.all([api.get('/alert-rules'), Promise.resolve(ctx.me.orgs)]);
  body.innerHTML = String(html`<div class="toolbar"><div class="muted">Rules are evaluated continuously against live telemetry. Global rules apply to every customer.</div><span class="grow"></span>
    ${ctx.can('manager') ? html`<button class="btn primary" data-new>${icon('plus', 'sm')}New rule</button>` : ''}</div><div class="card" id="tbl"></div>`);
  mountTable(body.querySelector('#tbl'), {
    rows,
    columns: [
      { key: 'name', label: 'Rule', render: (r) => html`<div class="cell-main">${r.name}</div><div class="cell-sub">${r.description || ''}</div>` },
      { key: 'severity', label: 'Severity', render: (r) => sevBadge(r.severity) },
      { key: 'type', label: 'Condition', render: (r) => html`<span class="mono small">${condText(r)}</span>` },
      { key: 'category', label: 'Applies to', render: (r) => html`${r.category ? CAT_LABEL[r.category] : 'All devices'}<div class="cell-sub">${r.org_name || 'All customers'}</div>` },
      { key: 'notify', label: 'Actions', render: (r) => html`${(r.notify || []).map((n) => html`<span class="chip">${n}</span> `)}${r.auto_ticket ? html`<span class="chip">auto-ticket</span>` : ''}` },
      { key: 'open_count', label: 'Open', align: 'right' }, { key: 'count_30d', label: '30 days', align: 'right' },
      { key: 'enabled', label: 'Enabled', render: (r) => html`<label class="switch"><input type="checkbox" data-toggle="${r.id}" ${r.enabled ? raw('checked') : ''} ${ctx.can('manager') && (!ctx.me.user.org_id || r.org_id) ? '' : raw('disabled')}><span class="slider"></span></label>` },
      ...(ctx.can('manager') ? [{ key: '_e', label: '', sortable: false, align: 'right', render: (r) => (!ctx.me.user.org_id || r.org_id ? html`<button class="btn xs ghost" data-edit="${r.id}">${icon('edit', 'xs')}</button><button class="btn xs ghost" data-del="${r.id}">${icon('trash', 'xs')}</button>` : html`<span class="small muted">Provider</span>`) }] : []),
    ],
  });
  body.addEventListener('change', async (e) => {
    const id = e.target.dataset.toggle; if (!id) return;
    await api.put(`/alert-rules/${id}`, { enabled: e.target.checked }); toast(`Rule ${e.target.checked ? 'enabled' : 'disabled'}`, 'success');
  });
  body.addEventListener('click', async (e) => {
    if (e.target.closest('[data-new]')) return ruleForm(null, orgs, ctx);
    const edit = e.target.closest('[data-edit]')?.dataset.edit;
    if (edit) return ruleForm(rows.find((r) => r.id === Number(edit)), orgs, ctx);
    const del = e.target.closest('[data-del]')?.dataset.del;
    if (del && (await confirmDlg('Delete this rule? Its open alerts will be resolved.', { danger: true, confirm: 'Delete rule' }))) { await api.del(`/alert-rules/${del}`); ctx.refresh(); }
  });
}

function condText(r) {
  switch (r.type) {
    case 'offline': return `offline ≥ ${r.duration_s || 0}s`;
    case 'metric': return `${r.metric} ${r.operator} ${r.threshold}${r.duration_s ? ` for ${r.duration_s}s` : ''}`;
    case 'firmware': return 'firmware ≠ latest certified';
    case 'warranty': return `warranty ends ≤ ${r.threshold || 60} days`;
    case 'drift': return 'config ≠ baseline';
    case 'readiness': return 'readiness = not ready';
    default: return r.type;
  }
}

async function ruleForm(rule, orgs, ctx) {
  const fields = [
    { name: 'name', label: 'Rule name', required: true, full: true },
    { name: 'type', label: 'Rule type', type: 'select', options: [{ value: 'offline', label: 'Device offline' }, { value: 'metric', label: 'Telemetry threshold' }, { value: 'firmware', label: 'Firmware out of date' }, { value: 'warranty', label: 'Warranty expiring' }, { value: 'drift', label: 'Configuration drift' }, { value: 'readiness', label: 'Room readiness failed' }] },
    { name: 'severity', label: 'Severity', type: 'select', options: ['critical', 'major', 'warning', 'info'] },
    { name: 'category', label: 'Device category', type: 'select', placeholder: 'All categories', options: Object.entries(CAT_LABEL).map(([value, label]) => ({ value, label })) },
    { name: 'metric', label: 'Telemetry metric', type: 'select', options: ALL_METRICS, showIf: 'type=metric' },
    { name: 'operator', label: 'Operator', type: 'select', options: ['>', '>=', '<', '<=', '==', '!='], showIf: 'type=metric' },
    { name: 'threshold', label: 'Threshold', placeholder: 'e.g. 70, true, Stopped', showIf: 'type=metric|warranty', help: 'For warranty rules: days before expiry.' },
    { name: 'duration_s', label: 'Must persist for (seconds)', type: 'number', min: 0, showIf: 'type=metric|offline' },
    { name: 'notify', label: 'Notify via', type: 'multiselect', options: ['in_app', 'email', 'teams', 'slack', 'sms', 'webhook'], full: true },
    { name: 'auto_ticket', label: 'Ticketing', type: 'checkbox', checkLabel: 'Open a ticket automatically' },
    { name: 'auto_resolve', label: 'Auto-resolve', type: 'checkbox', checkLabel: 'Resolve when the condition clears' },
    { name: 'description', label: 'Description', type: 'textarea', full: true, rows: 2 },
  ];
  if (!ctx.me.user.org_id) fields.splice(4, 0, { name: 'org_id', label: 'Customer', type: 'select', placeholder: 'All customers (global)', options: orgs.map((o) => ({ value: o.id, label: o.name })) });
  await formModal({
    title: rule ? 'Edit alert rule' : 'New alert rule', wide: true, fields,
    values: rule ? { ...rule, auto_ticket: !!rule.auto_ticket, auto_resolve: !!rule.auto_resolve } : { type: 'metric', severity: 'warning', operator: '>', notify: ['in_app'], auto_resolve: true, duration_s: 0 },
    onSubmit: async (v) => {
      if (v.org_id === '') v.org_id = null;
      if (rule) await api.put(`/alert-rules/${rule.id}`, v); else await api.post('/alert-rules', v);
      toast('Rule saved', 'success'); ctx.refresh();
    },
  });
}
export { empty };
