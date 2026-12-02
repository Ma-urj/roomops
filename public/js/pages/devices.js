// Devices & assets inventory with filters and bulk actions.
import { api, live } from '../api.js';
import { html, raw, icon, fmt, pageHeader, statusBadge, catIcon, CAT_LABEL, mountTable, debounce, toast, confirmDlg, formModal } from '../ui.js';

export default {
  async render(el, ctx) {
    const [devices0, sites] = await Promise.all([api.get('/devices'), api.get('/sites')]);
    let devices = devices0;
    const st = { q: ctx.query.q || '', category: ctx.query.category || '', status: ctx.query.status || '', site: ctx.query.site || '', flag: ctx.query.flag || '' };
    const today = new Date().toISOString().slice(0, 10);
    el.innerHTML = String(html`
      ${pageHeader('Devices & assets', 'Every managed AV, UC, IT and building device — live status, firmware and lifecycle', html`
        <a class="btn" href="${api.exportUrl('devices')}">${icon('download', 'sm')}Export CSV</a>
        ${ctx.can('manager') ? html`<button class="btn primary" data-act="add">${icon('plus', 'sm')}Add device</button>` : ''}`)}
      <div class="toolbar">
        <input type="search" id="q" placeholder="Name, serial, IP, asset tag…" value="${st.q}" style="width:240px" aria-label="Search devices">
        <select id="category" aria-label="Category"><option value="">All categories</option>${Object.entries(CAT_LABEL).map(([k, v]) => html`<option value="${k}" ${st.category === k ? raw('selected') : ''}>${v}</option>`)}</select>
        <select id="status" aria-label="Status"><option value="">Any status</option>${['online', 'offline', 'rebooting', 'updating'].map((s) => html`<option value="${s}" ${st.status === s ? raw('selected') : ''}>${fmt.label(s)}</option>`)}</select>
        <select id="site" aria-label="Site"><option value="">All sites</option>${sites.map((s) => html`<option value="${s.id}" ${String(st.site) === String(s.id) ? raw('selected') : ''}>${s.name}</option>`)}</select>
        <select id="flag" aria-label="Flags"><option value="">No flag filter</option>
          ${[['alerts', 'Has open alerts'], ['firmware', 'Firmware update available'], ['warranty', 'Warranty expired'], ['eol', 'Past end-of-life'], ['maintenance', 'In maintenance']].map(([k, v]) => html`<option value="${k}" ${st.flag === k ? raw('selected') : ''}>${v}</option>`)}</select>
        <span class="grow"></span><span class="muted small" id="count"></span>
      </div>
      <div id="bulk"></div>
      <div class="card" id="tbl"></div>`);

    const filtered = () => devices.filter((d) => (!st.category || d.category === st.category) && (!st.status || d.status === st.status) && (!st.site || String(d.site_id) === String(st.site))
      && (!st.flag || (st.flag === 'alerts' ? d.open_alerts > 0 : st.flag === 'firmware' ? d.firmware_latest && d.firmware !== d.firmware_latest : st.flag === 'warranty' ? d.warranty_expiry && d.warranty_expiry < today : st.flag === 'eol' ? d.eol_date && d.eol_date < today : st.flag === 'maintenance' ? d.maintenance : true)));

    const bulkBar = (ids) => {
      el.querySelector('#bulk').innerHTML = ids.length && ctx.can('technician') ? String(html`<div class="bulkbar"><strong>${ids.length} selected</strong><span class="grow"></span>
        <button class="btn sm" data-bulk="power_on">${icon('power', 'sm')}Power on</button><button class="btn sm" data-bulk="power_off">${icon('power', 'sm')}Power off</button>
        <button class="btn sm" data-bulk="reboot">${icon('refresh', 'sm')}Reboot</button><button class="btn sm" data-bulk="backup">${icon('download', 'sm')}Backup config</button>
        <button class="btn sm" data-bulk="maintenance_on">${icon('wrench', 'sm')}Maintenance on</button><button class="btn sm" data-bulk="maintenance_off">Maintenance off</button>
        <button class="btn sm ghost" data-bulk="clear">Clear</button></div>`) : '';
    };

    const table = mountTable(el.querySelector('#tbl'), {
      rows: filtered(), selectable: ctx.can('technician'), rowHref: (d) => `#/devices/${d.id}`, filterText: st.q, onSelect: bulkBar, pageSize: 50,
      columns: [
        { key: 'name', label: 'Device', search: (d) => `${d.name} ${d.serial} ${d.ip} ${d.asset_tag} ${d.model} ${d.room_name}`, render: (d) => html`<div class="row" style="gap:10px"><span class="dev-ico ${d.status === 'offline' ? 'offline' : d.power === 'on' ? 'on' : ''}" style="width:28px;height:28px">${catIcon(d.category, 'sm')}</span><div><div class="cell-main">${d.name}</div><div class="cell-sub">${d.manufacturer} ${d.model}</div></div></div>` },
        { key: 'room_name', label: 'Location', render: (d) => html`<a class="link" href="#/rooms/${d.room_id}">${d.room_name || '—'}</a><div class="cell-sub">${d.site_name}${ctx.me.user.org_id ? '' : ` · ${d.org_name}`}</div>` },
        { key: 'category', label: 'Category', render: (d) => CAT_LABEL[d.category] || d.category },
        { key: 'status', label: 'Status', render: (d) => html`${statusBadge(d.status, d.power)}${d.maintenance ? html` <span class="chip">maint.</span>` : ''}`, sort: (d) => ({ offline: 0, rebooting: 1, updating: 2, online: 3 }[d.status]) },
        { key: 'ip', label: 'IP address', render: (d) => html`<span class="mono">${d.ip || '—'}</span>` },
        { key: 'firmware', label: 'Firmware', render: (d) => html`<span class="mono">${d.firmware}</span>${d.firmware_latest && d.firmware !== d.firmware_latest ? html` <span class="badge tone-info subtle" title="Latest: ${d.firmware_latest}">update</span>` : ''}` },
        { key: 'warranty_expiry', label: 'Warranty', render: (d) => (d.warranty_expiry ? html`<span class="${d.warranty_expiry < today ? 'tone-text-critical' : ''}">${fmt.date(new Date(d.warranty_expiry + 'T00:00:00').getTime())}</span>` : '—') },
        { key: 'open_alerts', label: 'Alerts', align: 'right', render: (d) => (d.open_alerts ? html`<span class="badge tone-critical">${d.open_alerts}</span>` : html`<span class="muted">0</span>`) },
      ],
    });
    const count = () => { el.querySelector('#count').textContent = `${filtered().length} of ${devices.length} devices`; };
    count();
    const refilter = () => { table.setRows(filtered()); count(); };

    el.querySelector('#q').addEventListener('input', debounce((e) => { table.setFilter(e.target.value); }, 150));
    for (const id of ['category', 'status', 'site', 'flag']) el.querySelector(`#${id}`).addEventListener('change', (e) => { st[id] = e.target.value; refilter(); });

    el.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-bulk]')?.dataset.bulk;
      if (b) {
        if (b === 'clear') { table.clearSelection(); return; }
        const ids = table.selected;
        if (['reboot', 'power_off'].includes(b) && !(await confirmDlg(`${fmt.label(b)} ${ids.length} device(s)?`, { danger: true, confirm: fmt.label(b) }))) return;
        const r = await api.post('/devices/bulk', { ids, action: b });
        toast(`${r.ok} succeeded${r.failed ? `, ${r.failed} failed (unsupported or offline)` : ''}`, r.failed ? 'warning' : 'success');
        table.clearSelection();
        setTimeout(reload, 800);
      }
      if (e.target.closest('[data-act="add"]')) addDevice();
    });

    const reload = debounce(async () => { if (document.hidden) return; devices = await api.get('/devices'); refilter(); }, 500);
    ctx.every(15000, reload);
    ctx.on('alert', reload);
    // apply live status changes without refetching
    ctx.on('devices', (items) => {
      let changed = false;
      const map = new Map(devices.map((d) => [d.id, d]));
      for (const it of items) { const d = map.get(it.id); if (d && (d.status !== it.status || d.power !== it.power || d.firmware !== it.firmware)) { d.status = it.status; d.power = it.power; d.firmware = it.firmware; changed = true; } }
      if (changed && !table.selected.length) refilter();
    });
    void live;
  },
};

async function addDevice() {
  const [rooms, drivers] = await Promise.all([api.get('/rooms'), api.get('/drivers')]);
  await formModal({
    title: 'Add device', wide: true,
    intro: 'Choose a driver from the library — telemetry and control commands are configured automatically.',
    fields: [
      { name: 'name', label: 'Device name', required: true },
      { name: 'room_id', label: 'Room', type: 'select', required: true, placeholder: 'Select room…', options: rooms.map((r) => ({ value: r.id, label: `${r.name} — ${r.site_name}` })) },
      { name: 'driver_id', label: 'Driver (make & model)', type: 'select', required: true, placeholder: 'Select driver…', options: drivers.map((d) => ({ value: d.id, label: `${CAT_LABEL[d.category]} · ${d.manufacturer} ${d.model}` })) },
      { name: 'ip', label: 'IP address / hostname', placeholder: '10.0.0.50' },
      { name: 'serial', label: 'Serial number' }, { name: 'asset_tag', label: 'Asset tag' },
      { name: 'purchase_date', label: 'Purchase date', type: 'date' }, { name: 'purchase_cost', label: 'Purchase cost', type: 'number', min: 0 },
      { name: 'warranty_expiry', label: 'Warranty expiry', type: 'date' }, { name: 'eol_date', label: 'End of life', type: 'date' },
      { name: 'vendor', label: 'Vendor / integrator' },
    ],
    submitLabel: 'Add device',
    onSubmit: async (v) => { const d = await api.post('/devices', v); toast('Device added and monitoring started', 'success'); location.hash = `#/devices/${d.id}`; },
  });
}
