// Device driver library: browse, inspect and add custom drivers.
import { api } from '../api.js';
import { html, raw, icon, fmt, pageHeader, catIcon, CAT_LABEL, empty, toast, formModal, kv, debounce } from '../ui.js';

export default {
  async render(el, ctx) {
    if (ctx.params.id) return detail(el, ctx);
    const rows = await api.get('/drivers');
    const st = { q: '', cat: ctx.query.category || '' };
    const cats = [...new Set(rows.map((r) => r.category))];
    const mfrs = new Set(rows.map((r) => r.manufacturer));
    el.innerHTML = String(html`${pageHeader('Driver library', `${rows.length} certified drivers · ${mfrs.size} manufacturers · ${cats.length} device categories`, ctx.can('manager') ? html`<button class="btn primary" data-new>${icon('plus', 'sm')}Custom driver</button>` : '')}
      <div class="toolbar"><input type="search" id="q" placeholder="Manufacturer, model, protocol…" style="width:260px" aria-label="Search drivers">
        <select id="cat" aria-label="Category"><option value="">All categories</option>${cats.map((c) => html`<option value="${c}" ${st.cat === c ? raw('selected') : ''}>${CAT_LABEL[c]}</option>`)}</select><span class="grow"></span><span class="small muted" id="count"></span></div>
      <div id="grid"></div>`);
    const draw = () => {
      const list = rows.filter((r) => (!st.cat || r.category === st.cat) && (!st.q || `${r.manufacturer} ${r.model} ${r.protocol}`.toLowerCase().includes(st.q)));
      el.querySelector('#count').textContent = `${list.length} drivers`;
      el.querySelector('#grid').innerHTML = list.length ? String(html`<div class="dev-grid" style="grid-template-columns:repeat(auto-fill,minmax(280px,1fr))">${list.map((d) => html`<a class="card dev-card" href="#/drivers/${d.id}">
        <div class="dc-head"><div class="dev-ico">${catIcon(d.category)}</div><div style="min-width:0"><div class="dc-name">${d.manufacturer} ${d.model}</div><div class="dc-model">${CAT_LABEL[d.category]}${d.custom ? ' · custom' : ''}</div></div></div>
        <div class="small sec">${d.protocol}</div>
        <div class="row between small"><span class="muted">${d.commands.length} commands · ${d.telemetry.length} metrics</span><span class="chip">${d.device_count} in use</span></div></a>`)}</div>`) : String(empty('No drivers match', 'book'));
    };
    draw();
    el.querySelector('#q').addEventListener('input', debounce((e) => { st.q = e.target.value.toLowerCase(); draw(); }, 150));
    el.querySelector('#cat').addEventListener('change', (e) => { st.cat = e.target.value; draw(); });
    el.querySelector('[data-new]')?.addEventListener('click', () => formModal({
      title: 'New custom driver', wide: true, intro: 'Custom drivers inherit telemetry and commands from the device category; add certified firmware versions to enable compliance tracking.',
      fields: [{ name: 'manufacturer', label: 'Manufacturer', required: true }, { name: 'model', label: 'Model', required: true }, { name: 'category', label: 'Category', type: 'select', required: true, options: Object.entries(CAT_LABEL).map(([value, label]) => ({ value, label })) },
        { name: 'protocol', label: 'Control protocol', required: true, placeholder: 'e.g. RS-232 over IP, REST, SNMP' }, { name: 'firmware_latest', label: 'Latest certified firmware' }, { name: 'power_on_w', label: 'Power draw (W)', type: 'number' },
        { name: 'description', label: 'Description', type: 'textarea', full: true, rows: 2 }],
      onSubmit: async (v) => { const d = await api.post('/drivers', v); toast('Driver created', 'success'); location.hash = `#/drivers/${d.id}`; },
    }));
  },
};

async function detail(el, ctx) {
  const d = await api.get(`/drivers/${ctx.params.id}`);
  el.innerHTML = String(html`<div class="breadcrumb"><a href="#/drivers">Driver library</a>${icon('chevron-right', 'xs')}<span>${d.manufacturer}</span></div>
    <div class="page-head"><div class="row top" style="gap:14px"><div class="dev-ico" style="width:48px;height:48px">${catIcon(d.category)}</div><div><h1>${d.manufacturer} ${d.model}</h1><p class="sub">${CAT_LABEL[d.category]} · ${d.protocol} · driver v${d.version}</p></div></div>
      <div class="page-actions">${ctx.can('manager') ? html`<button class="btn" data-fw>${icon('plus', 'sm')}Certify firmware version</button>` : ''}</div></div>
    <div class="grid g2">
      <div class="card"><div class="card-head"><h3>Overview</h3></div><div class="body"><p class="sec">${d.description}</p>${kv([['Protocol', d.protocol], ['Latest firmware', html`<span class="mono">${d.firmware_latest}</span>`], ['Certified versions', d.firmware_versions.join(', ')], ['Power (on / standby)', `${d.power_on_w ?? '—'} W / ${d.power_standby_w ?? '—'} W`], d.rated_life_h ? ['Rated light-source life', `${fmt.num(d.rated_life_h)} h`] : null, ['Devices using driver', d.devices.length]])}</div></div>
      <div class="card"><div class="card-head"><h3>Telemetry</h3><span class="sub">${d.telemetry.length} points</span></div><div class="body"><div class="table-wrap"><table class="table"><thead><tr><th>Metric</th><th>Key</th><th>Type</th><th>Unit</th></tr></thead><tbody>${d.telemetry.map((t) => html`<tr><td>${t.label}</td><td class="mono">${t.key}</td><td>${t.type}</td><td>${t.unit || ''}</td></tr>`)}</tbody></table></div></div></div>
      <div class="card"><div class="card-head"><h3>Commands</h3><span class="sub">${d.commands.length}</span></div><div class="body"><div class="table-wrap"><table class="table"><thead><tr><th>Command</th><th>Name</th><th>Parameters</th></tr></thead><tbody>${d.commands.map((c) => html`<tr><td>${c.label}${c.danger ? html` <span class="chip">confirm</span>` : ''}</td><td class="mono">${c.name}</td><td class="small">${(c.params || []).map((p) => `${p.label}${p.options ? ` (${p.options.join(' | ')})` : p.min != null ? ` (${p.min}–${p.max})` : ''}`).join(', ') || '—'}</td></tr>`)}</tbody></table></div></div></div>
      <div class="card"><div class="card-head"><h3>Devices</h3></div><div class="body" style="padding:6px 0">${d.devices.length ? html`<div class="list">${d.devices.map((x) => html`<a class="list-item" href="#/devices/${x.id}"><div class="grow"><div class="title">${x.name}</div></div><span class="mono small">${x.firmware}</span>${x.firmware !== d.firmware_latest ? html`<span class="badge tone-info subtle">update</span>` : ''}</a>`)}</div>` : empty('No devices use this driver', 'monitor')}</div></div>
    </div>`);
  el.querySelector('[data-fw]')?.addEventListener('click', () => formModal({
    title: 'Certify firmware version', fields: [{ name: 'version', label: 'Version', required: true, full: true }, { name: 'latest', label: 'Mark as latest', type: 'checkbox', checkLabel: 'Make this the recommended version' }], values: { latest: true },
    onSubmit: async (v) => {
      const versions = [...new Set([...d.firmware_versions, v.version])];
      await api.put(`/drivers/${d.id}`, v.latest ? { firmware_versions: versions, firmware_latest: v.version } : { firmware_versions: versions });
      toast('Firmware version certified', 'success'); ctx.refresh();
    },
  }));
}
