// Administration: users & roles, customer organizations, API keys, audit log, platform settings.
import { api } from '../api.js';
import { html, raw, icon, fmt, pageHeader, tabs, toast, formModal, confirmDlg, mountTable, debounce, modal, field as fieldHtml } from '../ui.js';

const ROLE_DESC = { viewer: 'Read-only access to dashboards, rooms, devices and analytics', technician: 'Viewer + control devices, handle alerts, tickets and support', manager: 'Technician + configure rooms, devices, workflows, rules and firmware', admin: 'Full access including users, integrations and settings' };

export default {
  async render(el, ctx) {
    const items = [{ key: 'users', label: 'Users & roles', icon: 'users' }];
    if (!ctx.me.user.org_id && ctx.can('admin')) items.push({ key: 'orgs', label: 'Customers', icon: 'layers' });
    if (ctx.can('manager')) items.push({ key: 'apikeys', label: 'API keys', icon: 'key' }, { key: 'audit', label: 'Audit log', icon: 'history' });
    if (ctx.can('admin') && !ctx.me.user.org_id) items.push({ key: 'settings', label: 'Platform settings', icon: 'settings' });
    const tab = items.some((i) => i.key === ctx.query.tab) ? ctx.query.tab : 'users';
    el.innerHTML = String(html`${pageHeader('Administration', 'Access control, tenants, API access, auditing and platform configuration')}${tabs(items, tab)}<div id="body"></div>`);
    const body = el.querySelector('#body');
    return ({ users, orgs, apikeys, audit, settings }[tab])(body, ctx);
  },
};

async function users(body, ctx) {
  const rows = await api.get('/users');
  body.innerHTML = String(html`<div class="grid g4" style="margin-bottom:14px">${Object.entries(ROLE_DESC).map(([r, d]) => html`<div class="card card-pad"><div class="row between"><strong>${fmt.label(r)}</strong><span class="chip">${rows.filter((u) => u.role === r).length}</span></div><div class="small sec" style="margin-top:4px">${d}</div></div>`)}</div>
    <div class="toolbar"><span class="grow"></span>${ctx.can('admin') ? html`<button class="btn primary" data-new>${icon('plus', 'sm')}Invite user</button>` : ''}</div><div class="card" id="tbl"></div>`);
  mountTable(body.querySelector('#tbl'), {
    rows,
    columns: [
      { key: 'name', label: 'User', render: (u) => html`<div class="row" style="gap:10px"><span class="avatar">${u.name.split(' ').map((p) => p[0]).slice(0, 2).join('')}</span><div><div class="cell-main">${u.name}</div><div class="cell-sub">${u.email}</div></div></div>` },
      { key: 'title', label: 'Title' }, { key: 'role', label: 'Role', render: (u) => html`<span class="badge tone-${u.role === 'admin' ? 'accent' : 'neutral'} subtle">${fmt.label(u.role)}</span>` },
      { key: 'org_name', label: 'Scope', render: (u) => u.org_name || html`<span class="chip">Service provider (all customers)</span>` },
      { key: 'active', label: 'Status', render: (u) => html`<span class="badge ${u.active ? 'tone-good' : 'tone-neutral'} subtle">${u.active ? 'Active' : 'Disabled'}</span>` },
      { key: 'last_login', label: 'Last sign-in', render: (u) => (u.last_login ? fmt.ago(u.last_login) : 'Never') },
      ...(ctx.can('admin') ? [{ key: '_a', label: '', sortable: false, align: 'right', render: (u) => html`<button class="btn xs ghost" data-edit="${u.id}">${icon('edit', 'xs')}</button>${u.id !== ctx.me.user.id ? html`<button class="btn xs ghost" data-del="${u.id}">${icon('trash', 'xs')}</button>` : ''}` }] : []),
    ],
  });
  const fields = (isNew) => [
    { name: 'name', label: 'Full name', required: true }, { name: 'email', label: 'Email', type: 'email', required: true }, { name: 'title', label: 'Job title' }, { name: 'phone', label: 'Phone' },
    { name: 'role', label: 'Role', type: 'select', options: Object.keys(ROLE_DESC), help: 'Permissions are cumulative.' },
    ...(!ctx.me.user.org_id ? [{ name: 'org_id', label: 'Organization scope', type: 'select', placeholder: 'Service provider (all customers)', options: ctx.me.orgs.map((o) => ({ value: o.id, label: o.name })) }] : []),
    { name: 'password', label: isNew ? 'Initial password' : 'Reset password', type: 'password', required: isNew, autocomplete: 'new-password', help: isNew ? 'At least 8 characters' : 'Leave blank to keep current password' },
    ...(!isNew ? [{ name: 'active', label: 'Status', type: 'checkbox', checkLabel: 'Account active' }] : []),
  ];
  body.addEventListener('click', async (e) => {
    try {
      if (e.target.closest('[data-new]')) await formModal({ title: 'Invite user', wide: true, fields: fields(true), values: { role: 'technician' }, onSubmit: async (v) => { if (v.org_id === '') v.org_id = null; await api.post('/users', v); toast('User created', 'success'); ctx.refresh(); } });
      const edit = e.target.closest('[data-edit]')?.dataset.edit;
      if (edit) { const u = rows.find((x) => x.id === Number(edit)); await formModal({ title: `Edit ${u.name}`, wide: true, fields: fields(false), values: { ...u, active: !!u.active }, onSubmit: async (v) => { if (!v.password) delete v.password; if (v.org_id === '') v.org_id = null; await api.put(`/users/${u.id}`, v); toast('User updated', 'success'); ctx.refresh(); } }); }
      const del = e.target.closest('[data-del]')?.dataset.del;
      if (del && (await confirmDlg('Delete this user? Their API keys are revoked.', { danger: true, confirm: 'Delete user' }))) { await api.del(`/users/${del}`); ctx.refresh(); }
    } catch (ex) { toast(ex.message, 'error'); }
  });
}

async function orgs(body, ctx) {
  const rows = await api.get('/organizations');
  body.innerHTML = String(html`<div class="toolbar"><span class="muted">Each customer is an isolated tenant with its own sites, users, branding and SLA.</span><span class="grow"></span><button class="btn primary" data-new>${icon('plus', 'sm')}Add customer</button></div><div class="card" id="tbl"></div>`);
  mountTable(body.querySelector('#tbl'), {
    rows,
    columns: [
      { key: 'name', label: 'Customer', render: (o) => html`<div class="row" style="gap:10px"><span class="brand-mark" style="width:26px;height:26px;font-size:11px;background:${o.branding?.accent || 'var(--accent)'}">${o.name.slice(0, 2).toUpperCase()}</span><div><div class="cell-main">${o.name}</div><div class="cell-sub">${o.industry || ''}</div></div></div>` },
      { key: 'sla_tier', label: 'SLA', render: (o) => fmt.label(o.sla_tier) }, { key: 'sites', label: 'Sites', align: 'right' }, { key: 'rooms', label: 'Rooms', align: 'right' }, { key: 'devices', label: 'Devices', align: 'right' },
      { key: 'contact_email', label: 'Contact', render: (o) => html`${o.contact_name || ''}<div class="cell-sub">${o.contact_email || ''}</div>` },
      { key: '_a', label: '', sortable: false, align: 'right', render: (o) => html`<button class="btn xs ghost" data-edit="${o.id}">${icon('edit', 'xs')}</button><button class="btn xs ghost" data-del="${o.id}">${icon('trash', 'xs')}</button>` },
    ],
  });
  const fields = [{ name: 'name', label: 'Name', required: true }, { name: 'industry', label: 'Industry' }, { name: 'contact_name', label: 'Contact name' }, { name: 'contact_email', label: 'Contact email', type: 'email' },
    { name: 'sla_tier', label: 'SLA tier', type: 'select', options: ['standard', 'premium', 'enterprise'] }, { name: 'brand_name', label: 'White-label product name', help: 'Shown to this customer\'s users instead of RoomOps' }, { name: 'brand_accent', label: 'Brand colour', type: 'color' }];
  body.addEventListener('click', async (e) => {
    try {
      if (e.target.closest('[data-new]')) await formModal({ title: 'Add customer', wide: true, fields, values: { sla_tier: 'standard', brand_accent: '#5b6cff' }, onSubmit: async (v) => { await api.post('/organizations', { ...v, branding: { product_name: v.brand_name || undefined, accent: v.brand_accent } }); toast('Customer created', 'success'); ctx.refresh(); } });
      const edit = e.target.closest('[data-edit]')?.dataset.edit;
      if (edit) { const o = rows.find((x) => x.id === Number(edit)); await formModal({ title: `Edit ${o.name}`, wide: true, fields, values: { ...o, brand_name: o.branding?.product_name, brand_accent: o.branding?.accent || '#5b6cff' }, onSubmit: async (v) => { await api.put(`/organizations/${o.id}`, { ...v, branding: { product_name: v.brand_name || undefined, accent: v.brand_accent } }); toast('Customer updated', 'success'); ctx.refresh(); } }); }
      const del = e.target.closest('[data-del]')?.dataset.del;
      if (del) { const o = rows.find((x) => x.id === Number(del)); if (await confirmDlg(`Delete ${o.name} and ALL of its sites, rooms, devices, users and history? This cannot be undone.`, { danger: true, confirm: 'Delete customer' })) { await api.del(`/organizations/${o.id}`); ctx.refresh(); } }
    } catch (ex) { toast(ex.message, 'error'); }
  });
}

async function apikeys(body, ctx) {
  const rows = await api.get('/api-keys');
  body.innerHTML = String(html`<div class="toolbar"><span class="muted">API keys act with your role and scope. See Integrations → REST API for usage.</span><span class="grow"></span><button class="btn primary" data-new>${icon('plus', 'sm')}Create key</button></div><div class="card" id="tbl"></div>`);
  mountTable(body.querySelector('#tbl'), {
    rows, empty: 'No API keys',
    columns: [{ key: 'name', label: 'Name', render: (k) => html`<div class="cell-main">${k.name}</div><div class="cell-sub mono">${k.prefix}…</div>` }, { key: 'user_name', label: 'Owner' }, { key: 'created_at', label: 'Created', render: (k) => fmt.date(k.created_at) },
      { key: 'last_used_at', label: 'Last used', render: (k) => (k.last_used_at ? fmt.ago(k.last_used_at) : 'Never') }, { key: '_a', label: '', sortable: false, align: 'right', render: (k) => html`<button class="btn xs ghost" data-del="${k.id}">Revoke</button>` }],
  });
  body.addEventListener('click', async (e) => {
    if (e.target.closest('[data-new]')) {
      const v = await formModal({ title: 'Create API key', fields: [{ name: 'name', label: 'Key name', required: true, full: true, placeholder: 'e.g. ServiceNow integration' }], submitLabel: 'Create' });
      if (!v) return;
      const k = await api.post('/api-keys', v);
      modal({ title: 'API key created', body: html`<p class="sec">Copy this key now — it will not be shown again.</p><input readonly class="mono" value="${k.key}" style="width:100%" onclick="this.select()">`, actions: [{ label: 'Done', value: true }] }).done.then(() => ctx.refresh());
    }
    const del = e.target.closest('[data-del]')?.dataset.del;
    if (del && (await confirmDlg('Revoke this API key? Integrations using it will stop working immediately.', { danger: true, confirm: 'Revoke' }))) { await api.del(`/api-keys/${del}`); ctx.refresh(); }
  });
}

async function audit(body) {
  const load = (q) => api.get('/audit', { q, limit: 300 });
  let rows = await load('');
  body.innerHTML = String(html`<div class="toolbar"><input type="search" id="q" placeholder="Search actions, users, details…" style="width:280px" aria-label="Search audit log"><span class="grow"></span><span class="small muted">Every change and control action is recorded.</span></div><div class="card" id="tbl"></div>`);
  const t = mountTable(body.querySelector('#tbl'), {
    rows, pageSize: 60,
    columns: [{ key: 'ts', label: 'Time', render: (r) => html`<span class="nowrap">${fmt.datetime(r.ts)}</span>` }, { key: 'actor', label: 'Actor' }, { key: 'action', label: 'Action', render: (r) => html`<span class="mono small">${r.action}</span>` },
      { key: 'entity_type', label: 'Entity', render: (r) => (r.entity_type ? `${r.entity_type}${r.entity_id ? ` #${r.entity_id}` : ''}` : '—') }, { key: 'details', label: 'Details', render: (r) => html`<span class="small muted mono">${(r.details || '').slice(0, 140)}</span>` }, { key: 'ip', label: 'IP', render: (r) => html`<span class="small mono">${r.ip || ''}</span>` }],
  });
  body.querySelector('#q').addEventListener('input', debounce(async (e) => { rows = await load(e.target.value); t.setRows(rows); }, 300));
}

async function settings(body, ctx) {
  const s = await api.get('/settings');
  const fields = [
    { name: 'product_name', label: 'Product name (white label)', required: true }, { name: 'accent', label: 'Brand colour', type: 'color' }, { name: 'support_email', label: 'Support email', type: 'email' },
    { name: 'currency', label: 'Currency', type: 'select', options: ['USD', 'EUR', 'GBP', 'CAD', 'AUD'] }, { name: 'energy_cost_kwh', label: 'Energy cost per kWh', type: 'number', step: 0.01 }, { name: 'co2_kg_per_kwh', label: 'Grid carbon intensity (kg CO₂e/kWh)', type: 'number', step: 0.01 },
    { name: 'labor_rate', label: 'Technician labor rate / hour', type: 'number' }, { name: 'truck_roll_cost', label: 'Cost per site visit', type: 'number' },
    { name: 'sla_critical', label: 'SLA — critical (hours)', type: 'number' }, { name: 'sla_high', label: 'SLA — high (hours)', type: 'number' }, { name: 'sla_medium', label: 'SLA — medium (hours)', type: 'number' }, { name: 'sla_low', label: 'SLA — low (hours)', type: 'number' },
    { name: 'bh_start', label: 'Business day starts (hour)', type: 'number', min: 0, max: 23 }, { name: 'bh_end', label: 'Business day ends (hour)', type: 'number', min: 1, max: 24 },
    { name: 'sim_fault_rate', label: 'Simulator fault rate multiplier', type: 'number', step: 0.5, min: 0, help: 'Demo only: 0 disables random faults; 3 makes the estate noisier.' },
  ];
  const values = { ...s, sla_critical: s.sla_hours?.critical, sla_high: s.sla_hours?.high, sla_medium: s.sla_hours?.medium, sla_low: s.sla_hours?.low, bh_start: s.business_hours?.start, bh_end: s.business_hours?.end };
  body.innerHTML = String(html`<div class="card" style="max-width:900px"><div class="card-head"><h3>Platform settings</h3></div><div class="body"><form class="form-grid" id="sf" onsubmit="return false">${fields.map((f) => raw(String(fieldHtml(f, values[f.name]))))}</form>
    <div class="row" style="margin-top:14px"><button class="btn primary" id="save">Save settings</button></div></div></div>`);
  body.querySelector('#save').addEventListener('click', async () => {
    const f = body.querySelector('#sf');
    const g = (n) => f.querySelector(`[name="${n}"]`).value;
    const num = (n) => Number(g(n));
    await api.put('/settings', {
      product_name: g('product_name'), accent: g('accent'), support_email: g('support_email'), currency: g('currency'), energy_cost_kwh: num('energy_cost_kwh'), co2_kg_per_kwh: num('co2_kg_per_kwh'),
      labor_rate: num('labor_rate'), truck_roll_cost: num('truck_roll_cost'), sla_hours: { critical: num('sla_critical'), high: num('sla_high'), medium: num('sla_medium'), low: num('sla_low') },
      business_hours: { ...(s.business_hours || {}), start: num('bh_start'), end: num('bh_end') }, sim_fault_rate: num('sim_fault_rate'),
    });
    toast('Settings saved — reload to apply branding', 'success');
  });
  void ctx;
}
