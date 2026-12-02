// Sites, buildings and edge gateways.
import { api } from '../api.js';
import { html, raw, icon, fmt, pageHeader, tabs, empty, toast, formModal, confirmDlg, meter, mountTable } from '../ui.js';

export default {
  async render(el, ctx) {
    const tab = ctx.query.tab || 'sites';
    el.innerHTML = String(html`${pageHeader('Sites & gateways', 'Your estate hierarchy and the on-premises gateways that connect devices to the cloud')}
      ${tabs([{ key: 'sites', label: 'Sites & buildings', icon: 'building' }, { key: 'gateways', label: 'Edge gateways', icon: 'server' }], tab)}<div id="body"></div>`);
    const body = el.querySelector('#body');
    return tab === 'gateways' ? gateways(body, ctx) : sites(body, ctx);
  },
};

async function sites(body, ctx) {
  const rows = await api.get('/sites');
  body.innerHTML = String(html`<div class="toolbar"><span class="grow"></span>${ctx.can('manager') ? html`<button class="btn" data-act="add-building">${icon('plus', 'sm')}Add building</button><button class="btn primary" data-act="add-site">${icon('plus', 'sm')}Add site</button>` : ''}</div>
    <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(360px,1fr))">${rows.map((s) => html`<div class="card">
      <div class="card-head"><h3>${icon('building', 'sm')}${s.name}</h3>${ctx.can('manager') ? html`<button class="btn xs ghost" data-edit-site="${s.id}">${icon('edit', 'xs')}</button>` : ''}</div>
      <div class="body"><div class="small muted">${s.address || ''}${s.city ? `, ${s.city}` : ''}${s.country ? ` · ${s.country}` : ''}${ctx.me.user.org_id ? '' : ` · ${s.org_name}`}</div>
        <div class="row" style="margin:12px 0;gap:18px;flex-wrap:wrap">
          <div><div class="kpi-value" style="font-size:20px">${s.rooms}</div><div class="small muted">rooms</div></div>
          <div><div class="kpi-value" style="font-size:20px">${s.devices}</div><div class="small muted">devices</div></div>
          <div><div class="kpi-value ${s.offline ? 'tone-text-critical' : ''}" style="font-size:20px">${s.offline}</div><div class="small muted">offline</div></div>
          <div><div class="kpi-value" style="font-size:20px">${s.rooms_in_use}</div><div class="small muted">in use</div></div>
        </div>
        <div class="small muted">Rooms ready</div><div class="row">${meter(s.rooms ? (s.rooms_ready / s.rooms) * 100 : 0, s.rooms_ready === s.rooms ? 'good' : 'warning')}<span class="small num">${s.rooms_ready}/${s.rooms}</span></div>
        <div class="section-title" style="margin-top:14px">Buildings</div>
        ${s.buildings.length ? s.buildings.map((b) => html`<div class="row between" style="padding:6px 0;border-top:1px solid var(--border)"><span>${icon('door', 'sm')} ${b.name} <span class="muted small">· ${b.floors} floors</span></span><a class="small link" href="#/rooms?site=${s.id}">${b.rooms} rooms</a></div>`) : html`<div class="muted small">No buildings</div>`}
      </div></div>`)}</div>${!rows.length ? empty('No sites yet', 'building') : ''}`);
  const siteFields = [{ name: 'name', label: 'Site name', required: true, full: true }, { name: 'address', label: 'Address', full: true }, { name: 'city', label: 'City' }, { name: 'country', label: 'Country' }, { name: 'timezone', label: 'Time zone', placeholder: 'America/New_York' }];
  if (!ctx.me.user.org_id) siteFields.push({ name: 'org_id', label: 'Customer', type: 'select', required: true, options: ctx.me.orgs.map((o) => ({ value: o.id, label: o.name })) });
  body.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    const edit = e.target.closest('[data-edit-site]')?.dataset.editSite;
    if (act === 'add-site') await formModal({ title: 'Add site', fields: siteFields, onSubmit: async (v) => { await api.post('/sites', v); toast('Site created', 'success'); ctx.refresh(); } });
    if (act === 'add-building') await formModal({ title: 'Add building', fields: [{ name: 'site_id', label: 'Site', type: 'select', required: true, options: rows.map((s) => ({ value: s.id, label: s.name })) }, { name: 'name', label: 'Building name', required: true }, { name: 'floors', label: 'Floors', type: 'number', min: 1 }], values: { floors: 1 }, onSubmit: async (v) => { await api.post('/buildings', v); toast('Building added', 'success'); ctx.refresh(); } });
    if (edit) { const s = rows.find((x) => x.id === Number(edit)); await formModal({ title: `Edit ${s.name}`, fields: siteFields.filter((f) => f.name !== 'org_id'), values: s, onSubmit: async (v) => { await api.put(`/sites/${s.id}`, v); toast('Site updated', 'success'); ctx.refresh(); } }); }
  });
}

async function gateways(body, ctx) {
  const [rows, sitesList] = await Promise.all([api.get('/gateways'), api.get('/sites')]);
  body.innerHTML = String(html`<div class="callout" style="margin-bottom:14px">Gateways run on-site (VM, container or appliance), poll devices over local protocols and relay telemetry and commands over an outbound TLS connection — no inbound firewall rules required.</div>
    <div class="toolbar"><span class="grow"></span>${ctx.can('manager') ? html`<button class="btn primary" data-act="add">${icon('plus', 'sm')}Register gateway</button>` : ''}</div><div class="card" id="tbl"></div>`);
  mountTable(body.querySelector('#tbl'), {
    rows,
    columns: [
      { key: 'name', label: 'Gateway', render: (g) => html`<div class="cell-main">${g.name}</div><div class="cell-sub mono">${g.hostname || ''} · ${g.ip || ''}</div>` },
      { key: 'site_name', label: 'Site', render: (g) => html`${g.site_name}<div class="cell-sub">${g.org_name}</div>` },
      { key: 'status', label: 'Status', render: (g) => html`<span class="badge ${g.status === 'online' ? 'tone-good' : 'tone-warning'}"><span class="dot"></span>${fmt.label(g.status)}</span>` },
      { key: 'version', label: 'Version', render: (g) => html`<span class="mono">${g.version}</span>` },
      { key: 'devices', label: 'Devices', align: 'right' },
      { key: 'cpu', label: 'CPU', render: (g) => html`<div class="row" style="min-width:110px">${meter(g.cpu, g.cpu > 80 ? 'critical' : 'accent')}<span class="small num">${Math.round(g.cpu)}%</span></div>` },
      { key: 'memory', label: 'Memory', render: (g) => html`<div class="row" style="min-width:110px">${meter(g.memory, g.memory > 85 ? 'critical' : 'accent')}<span class="small num">${Math.round(g.memory)}%</span></div>` },
      { key: 'uptime_s', label: 'Uptime', render: (g) => fmt.dur(g.uptime_s * 1000) },
      { key: 'last_seen', label: 'Heartbeat', render: (g) => fmt.ago(g.last_seen) },
      ...(ctx.can('technician') ? [{ key: '_a', label: '', sortable: false, align: 'right', render: (g) => html`<button class="btn xs" data-restart="${g.id}">${icon('refresh', 'xs')}Restart</button>` }] : []),
    ],
  });
  body.addEventListener('click', async (e) => {
    const id = e.target.closest('[data-restart]')?.dataset.restart;
    if (id && (await confirmDlg('Restart this gateway service? Telemetry from its site pauses for ~30 seconds.', { confirm: 'Restart' }))) { const r = await api.post(`/gateways/${id}/restart`); toast(r.message, 'success'); setTimeout(() => ctx.refresh(), 800); }
    if (e.target.closest('[data-act="add"]')) {
      await formModal({ title: 'Register gateway', fields: [{ name: 'name', label: 'Name', required: true }, { name: 'site_id', label: 'Site', type: 'select', required: true, options: sitesList.map((s) => ({ value: s.id, label: s.name })) }, { name: 'hostname', label: 'Hostname' }, { name: 'ip', label: 'IP address' }],
        onSubmit: async (v) => {
          const r = await api.post('/gateways', v);
          await formModal({ title: 'Gateway registered', intro: 'Install the gateway agent on-site and enter this one-time enrollment key. It will not be shown again.', fields: [{ name: 'key', label: 'Enrollment key', full: true }], values: { key: r.enrollment_key }, submitLabel: 'Done' });
          ctx.refresh();
        } });
    }
  });
  void raw;
}
