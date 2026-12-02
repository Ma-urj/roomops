// Device detail: live telemetry, control, events, alerts, configuration management, asset lifecycle, documents.
import { api } from '../api.js';
import { html, raw, icon, fmt, esc, tabs, statusBadge, catIcon, CAT_LABEL, sevBadge, alertStatus, kv, empty, toast, confirmDlg, formModal, kpi, modal, debounce } from '../ui.js';
import { chart } from '../charts.js';
import { telemetryTiles, teleFmt, commandPanel, bindCommands, documentsSection } from './_shared.js';

export default {
  async render(el, ctx) {
    const id = ctx.params.id;
    const tab = ctx.query.tab || 'overview';
    let d = await api.get(`/devices/${id}`);

    const header = () => html`
      <div class="breadcrumb"><a href="#/devices">Devices</a>${icon('chevron-right', 'xs')}<a href="#/rooms/${d.room_id}">${d.room_name}</a>${icon('chevron-right', 'xs')}<span>${d.site_name}</span></div>
      <div class="page-head"><div class="row top" style="gap:14px"><div class="dev-ico ${d.status === 'offline' ? 'offline' : d.power === 'on' ? 'on' : ''}" style="width:48px;height:48px">${catIcon(d.category)}</div>
        <div><h1>${d.name}</h1><p class="sub">${d.manufacturer} ${d.model} · ${CAT_LABEL[d.category]}</p>
        <div class="row wrap" style="margin-top:8px" id="dev-badges">${statusBadge(d.status, d.power)}${d.fault ? html`<span class="badge tone-critical subtle">${fmt.label(d.fault)}</span>` : ''}${d.maintenance ? html`<span class="badge tone-warning">${icon('wrench', 'xs')}Maintenance mode</span>` : ''}${d.drift?.length ? html`<span class="badge tone-warning subtle">Config drift</span>` : ''}</div></div></div>
        <div class="page-actions">${ctx.can('technician') ? html`
          ${CAT_LABEL[d.category] && d.commands.some((c) => c.name === 'reboot') ? html`<button class="btn" data-act="reboot">${icon('refresh', 'sm')}Reboot</button>` : ''}
          ${d.pdu_outlet ? html`<button class="btn" data-act="cycle">${icon('plug', 'sm')}Power-cycle outlet</button>` : ''}
          <button class="btn" data-act="maint">${icon('wrench', 'sm')}${d.maintenance ? 'End maintenance' : 'Maintenance mode'}</button>` : ''}</div></div>
      ${tabs([{ key: 'overview', label: 'Overview' }, { key: 'control', label: 'Control' }, { key: 'events', label: 'Event log' }, { key: 'alerts', label: 'Alerts', count: d.alerts.filter((a) => a.status !== 'resolved').length },
        { key: 'config', label: 'Configuration' }, { key: 'asset', label: 'Asset & lifecycle' }, { key: 'documents', label: 'Documents' }], tab)}`;

    const draw = async () => {
      let body;
      if (tab === 'overview') body = await overview(d);
      else if (tab === 'control') body = control(d, ctx);
      else if (tab === 'events') body = await events(d);
      else if (tab === 'alerts') body = alertsTab(d);
      else if (tab === 'config') body = await config(d, ctx);
      else if (tab === 'asset') body = asset(d, ctx);
      else body = html`<div id="docs"></div>`;
      el.innerHTML = String(html`${header()}<div id="tab">${body}</div>`);
      ctx.hydrate();
      if (tab === 'documents') documentsSection(el.querySelector('#docs'), 'device', d.id, ctx);
    };
    await draw();
    bindCommands(el, async () => { d = await api.get(`/devices/${id}`); if (tab !== 'control') draw(); });

    el.addEventListener('click', async (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (!act) return;
      try {
        if (act === 'reboot') {
          if (!(await confirmDlg(`Reboot ${d.name}? It will be unavailable for ~30 seconds.`, { danger: true, confirm: 'Reboot' }))) return;
          toast((await api.post(`/devices/${d.id}/command`, { command: 'reboot' })).message, 'success');
        }
        if (act === 'cycle') {
          if (!(await confirmDlg(`Cut and restore mains power to ${d.name} at ${d.pdu_outlet.pdu_name} outlet ${d.pdu_outlet.outlet}?`, { danger: true, confirm: 'Power-cycle' }))) return;
          toast((await api.post(`/devices/${d.pdu_outlet.pdu_id}/command`, { command: 'outlet_cycle', params: { outlet: String(d.pdu_outlet.outlet) } })).message, 'success');
        }
        if (act === 'maint') { await api.post(`/devices/${d.id}/maintenance`, { on: !d.maintenance }); toast(d.maintenance ? 'Maintenance mode ended' : 'Maintenance mode on — alerts suppressed', 'success'); }
        if (act === 'backup') { await api.post(`/devices/${d.id}/backups`, { note: 'Manual backup' }); toast('Configuration backed up', 'success'); }
        if (act === 'baseline') { if (!(await confirmDlg('Approve the current configuration as this device\'s baseline? Drift alerts will compare against it.'))) return; await api.post(`/devices/${d.id}/baseline`); toast('Baseline updated', 'success'); }
        if (act === 'restore') {
          const bid = e.target.closest('[data-bid]').dataset.bid;
          if (!(await confirmDlg('Push this backup to the device? The current configuration will be overwritten.', { danger: true, confirm: 'Restore' }))) return;
          await api.post(`/devices/${d.id}/backups/${bid}/restore`); toast('Configuration restored', 'success');
        }
        if (act === 'view-backup') {
          const bid = Number(e.target.closest('[data-bid]').dataset.bid);
          const b = (await api.get(`/devices/${d.id}/backups`)).find((x) => x.id === bid);
          modal({ title: `Backup · ${fmt.datetime(b.created_at)}`, wide: true, body: html`<pre class="code">${JSON.stringify(b.config, null, 2)}</pre>` });
          return;
        }
        if (act === 'edit-config') {
          await formModal({ title: 'Edit & push configuration', wide: true, fields: [{ name: 'config', label: 'Configuration (JSON)', type: 'json', rows: 16, full: true }], values: { config: d.config }, submitLabel: 'Push to device',
            onSubmit: async (v) => { await api.put(`/devices/${d.id}/config`, { config: v.config }); toast('Configuration pushed', 'success'); } });
        }
        if (act === 'edit-asset') {
          await formModal({ title: 'Edit device', wide: true, fields: [
            { name: 'name', label: 'Name', required: true }, { name: 'ip', label: 'IP address' }, { name: 'serial', label: 'Serial' }, { name: 'mac', label: 'MAC' }, { name: 'asset_tag', label: 'Asset tag' }, { name: 'vendor', label: 'Vendor' },
            { name: 'purchase_date', label: 'Purchase date', type: 'date' }, { name: 'purchase_cost', label: 'Purchase cost', type: 'number' }, { name: 'warranty_expiry', label: 'Warranty expiry', type: 'date' }, { name: 'eol_date', label: 'End of life', type: 'date' },
            { name: 'monitored', label: 'Monitoring', type: 'checkbox', checkLabel: 'Monitor this device' }, { name: 'notes', label: 'Notes', type: 'textarea', full: true }],
          values: d, onSubmit: async (v) => { await api.put(`/devices/${d.id}`, v); toast('Device updated', 'success'); } });
        }
        if (act === 'delete') {
          if (!(await confirmDlg(`Remove ${d.name} from monitoring and inventory?`, { danger: true, confirm: 'Delete device' }))) return;
          await api.del(`/devices/${d.id}`); toast('Device removed', 'success'); location.hash = '#/devices'; return;
        }
        d = await api.get(`/devices/${id}`);
        draw();
      } catch (ex) { toast(ex.message, 'error'); }
    });

    // live telemetry
    const refetch = debounce(async () => { d = await api.get(`/devices/${id}`); if (!['control', 'config', 'asset', 'documents'].includes(tab)) draw(); }, 800);
    ctx.on('devices', (items) => {
      const it = items.find((x) => x.id === d.id);
      if (!it) return;
      const statusChanged = it.status !== d.status || it.power !== d.power;
      Object.assign(d, it);
      if (statusChanged) { refetch(); return; }
      for (const m of d.telemetry_meta) {
        const cell = el.querySelector(`[data-tele="${m.key}"]`);
        if (cell && d.state[m.key] !== undefined) cell.innerHTML = String(html`${teleFmt(d.state[m.key], m)}`);
      }
    });
    ctx.on('alert', (a) => { if (a.device_id === d.id) refetch(); });
  },
};

async function overview(d) {
  const metrics = await api.get(`/devices/${d.id}/metrics`, { hours: 24 });
  const chartable = d.telemetry_meta.filter((m) => m.chart && metrics[m.key]?.length);
  const s30 = d.stats_30d || {};
  return html`
    <div class="kpis">
      ${kpi({ label: 'Uptime · 30d', value: s30.uptime_pct != null ? `${s30.uptime_pct}%` : '—', ic: 'activity', tone: s30.uptime_pct >= 99.5 ? 'good' : undefined })}
      ${kpi({ label: 'Usage · 30d', value: html`${fmt.num(s30.usage_hours, 1)}<small>h</small>`, ic: 'clock' })}
      ${kpi({ label: 'Energy · 30d', value: html`${fmt.num(s30.energy_kwh, 1)}<small>kWh</small>`, ic: 'leaf' })}
      ${kpi({ label: 'Last seen', value: d.status === 'offline' ? fmt.ago(d.status_since) : 'Live', sub: d.status === 'offline' ? 'Unreachable' : `${d.driver?.protocol}`, ic: 'wifi', tone: d.status === 'offline' ? 'critical' : 'good' })}
    </div>
    <div class="grid" style="grid-template-columns:minmax(0,2fr) minmax(0,1fr)">
      <div class="stack">
        <div class="card"><div class="card-head"><h3>${icon('activity', 'sm')}Live telemetry</h3><span class="sub">updates every 5 s</span></div><div class="body">${telemetryTiles(d, d.telemetry_meta)}</div></div>
        ${chartable.length ? html`<div class="grid g2">${chartable.map((m) => html`<div class="card"><div class="card-head"><h3>${m.label}</h3><span class="sub">24 h${m.unit ? ` · ${m.unit}` : ''}</span></div><div class="body">${chart('line', { height: 170, labels: metrics[m.key].map((p) => p[0]), xFormat: (t) => fmt.time(t), tipTitle: (t) => fmt.datetime(t), valueFormat: (v) => `${fmt.num(v, 1)}${m.unit ? ' ' + m.unit : ''}`, series: [{ name: m.label, values: metrics[m.key].map((p) => p[1]) }] })}</div></div>`)}</div>` : ''}
      </div>
      <div class="stack">
        <div class="card"><div class="card-head"><h3>${icon('info', 'sm')}Device</h3></div><div class="body">${kv([
          ['Room', html`<a class="link" href="#/rooms/${d.room_id}">${d.room_name}</a>`], ['Organization', d.org_name], ['IP address', html`<span class="mono">${d.ip || '—'}</span>`], ['MAC', html`<span class="mono">${d.mac || '—'}</span>`],
          ['Serial', d.serial], ['Firmware', html`<span class="mono">${d.firmware}</span>${d.driver?.firmware_latest && d.driver.firmware_latest !== d.firmware ? html` <span class="badge tone-info subtle">${d.driver.firmware_latest} available</span>` : ''}`],
          ['Driver', html`<a class="link" href="#/drivers/${d.driver_id}">${d.driver?.protocol}</a>`], ['Gateway', d.gateway_name], d.pdu_outlet ? ['Power', `${d.pdu_outlet.pdu_name} · outlet ${d.pdu_outlet.outlet} (${d.pdu_outlet.state})`] : null])}</div></div>
        <div class="card"><div class="card-head"><h3>${icon('bell', 'sm')}Open alerts</h3></div><div class="body" style="padding:6px 0">${d.alerts.filter((a) => a.status !== 'resolved').length ? html`<div class="list">${d.alerts.filter((a) => a.status !== 'resolved').map((a) => html`<a class="list-item" href="#/alerts/${a.id}"><span class="sev-bar sev-${a.severity}"></span><div class="grow"><div class="title">${a.title}</div><div class="meta">${fmt.ago(a.created_at)}</div></div>${sevBadge(a.severity)}</a>`)}</div>` : empty('No open alerts', 'check-circle')}</div></div>
      </div>
    </div>`;
}

function control(d, ctx) {
  if (!ctx.can('technician')) return html`<div class="callout">Remote control requires the technician role.</div>`;
  return html`<div class="card"><div class="card-head"><h3>${icon('sliders', 'sm')}Commands</h3><span class="sub">via ${d.driver?.protocol}</span></div><div class="body">
    ${d.status !== 'online' ? html`<div class="callout bad" style="margin-bottom:12px">Device is ${d.status}; commands will fail until it is reachable.${d.pdu_outlet ? ' Try power-cycling its PDU outlet.' : ''}</div>` : ''}
    ${commandPanel(d, d.commands)}</div></div>
    ${d.category === 'pdu' ? html`<div class="card" style="margin-top:14px"><div class="card-head"><h3>${icon('plug', 'sm')}Outlets</h3></div><div class="body"><div class="table-wrap"><table class="table"><thead><tr><th>#</th><th>Feeds</th><th>State</th><th class="right">Load</th></tr></thead><tbody>
      ${(d.state.outlets || []).map((o) => html`<tr><td>${o.n}</td><td>${o.device_id ? html`<a class="link" href="#/devices/${o.device_id}">${o.name}</a>` : o.name}</td><td><span class="badge ${o.state === 'on' ? 'tone-good' : 'tone-neutral'}">${o.state}</span></td><td class="right">${fmt.num(o.power_w, 1)} W</td></tr>`)}</tbody></table></div></div></div>` : ''}`;
}

async function events(d) {
  const ev = await api.get(`/devices/${d.id}/events`, { limit: 200 });
  return html`<div class="card"><div class="card-head"><h3>${icon('history', 'sm')}Event log</h3><span class="sub">${ev.length} events</span></div><div class="body">${ev.length ? html`<div class="table-wrap"><table class="table"><thead><tr><th>Time</th><th>Type</th><th>Event</th><th>Actor</th></tr></thead><tbody>
    ${ev.map((e) => html`<tr><td class="nowrap">${fmt.datetime(e.ts)}</td><td><span class="chip">${e.type}</span></td><td>${e.message}</td><td class="small muted">${e.actor}</td></tr>`)}</tbody></table></div>` : empty('No events recorded', 'history')}</div></div>`;
}

function alertsTab(d) {
  return html`<div class="card"><div class="body" style="padding:6px 0">${d.alerts.length ? html`<div class="list">${d.alerts.map((a) => html`<a class="list-item" href="#/alerts/${a.id}"><span class="sev-bar sev-${a.severity}"></span><div class="grow"><div class="title">${a.title}</div><div class="meta">${a.message} · ${fmt.datetime(a.created_at)}${a.resolved_by ? ` · ${a.resolved_by}` : ''}</div></div>${alertStatus(a.status)}</a>`)}</div>` : empty('No alerts for this device', 'check-circle')}</div></div>`;
}

async function config(d, ctx) {
  const backups = await api.get(`/devices/${d.id}/backups`);
  const diffLines = (a, b, prefix = '') => {
    const out = [];
    for (const k of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) {
      const p = prefix ? `${prefix}.${k}` : k;
      if (a?.[k] && b?.[k] && typeof a[k] === 'object' && typeof b[k] === 'object' && !Array.isArray(a[k])) out.push(...diffLines(a[k], b[k], p));
      else if (JSON.stringify(a?.[k]) !== JSON.stringify(b?.[k])) out.push({ p, from: a?.[k], to: b?.[k] });
    }
    return out;
  };
  const diffs = d.baseline_config ? diffLines(d.baseline_config, d.config) : [];
  return html`<div class="grid g2">
    <div class="card"><div class="card-head"><h3>${icon('file', 'sm')}Running configuration</h3><div class="row">
      ${ctx.can('technician') ? html`<button class="btn sm" data-act="backup">${icon('download', 'sm')}Back up now</button>` : ''}
      ${ctx.can('manager') ? html`<button class="btn sm" data-act="edit-config">${icon('edit', 'sm')}Edit & push</button>` : ''}</div></div>
      <div class="body"><pre class="code">${JSON.stringify(d.config, null, 2)}</pre></div></div>
    <div class="stack">
      <div class="card"><div class="card-head"><h3>${icon('git', 'sm')}Drift from baseline</h3>${ctx.can('manager') ? html`<button class="btn sm" data-act="baseline">Approve current as baseline</button>` : ''}</div><div class="body">
        ${!d.baseline_config ? html`<div class="muted">No baseline set.</div>` : diffs.length ? html`<div class="callout warn" style="margin-bottom:10px">${diffs.length} setting(s) differ from the approved baseline.</div>
          <pre class="code">${raw(diffs.map((x) => `<span class="diff-del">- ${esc(x.p)}: ${esc(JSON.stringify(x.from))}</span>\n<span class="diff-add">+ ${esc(x.p)}: ${esc(JSON.stringify(x.to))}</span>`).join('\n'))}</pre>`
          : html`<div class="callout good">Configuration matches the approved baseline.</div>`}</div></div>
      <div class="card"><div class="card-head"><h3>${icon('history', 'sm')}Backups</h3></div><div class="body" style="padding:6px 0">
        ${backups.length ? html`<div class="list">${backups.map((b) => html`<div class="list-item" data-bid="${b.id}"><div class="grow"><div class="title">${fmt.datetime(b.created_at)}</div><div class="meta">${b.note} · ${b.created_by}</div></div>
          <button class="btn xs ghost" data-act="view-backup">View</button>${ctx.can('manager') ? html`<button class="btn xs" data-act="restore">Restore</button>` : ''}</div>`)}</div>` : empty('No backups yet', 'history')}</div></div>
    </div></div>`;
}

function asset(d, ctx) {
  const today = new Date().toISOString().slice(0, 10);
  const age = d.purchase_date ? (Date.now() - new Date(d.purchase_date).getTime()) / (365 * 86400000) : null;
  const life = d.purchase_date && d.eol_date ? (Date.now() - new Date(d.purchase_date).getTime()) / (new Date(d.eol_date).getTime() - new Date(d.purchase_date).getTime()) : null;
  const book = life != null && d.purchase_cost ? d.purchase_cost * Math.max(0, 1 - life) : null;
  return html`<div class="grid g2">
    <div class="card"><div class="card-head"><h3>${icon('tool', 'sm')}Asset record</h3>${ctx.can('manager') ? html`<div class="row"><button class="btn sm" data-act="edit-asset">${icon('edit', 'sm')}Edit</button><button class="btn sm ghost" data-act="delete">${icon('trash', 'sm')}</button></div>` : ''}</div><div class="body">${kv([
      ['Asset tag', d.asset_tag], ['Serial', d.serial], ['Manufacturer', d.manufacturer], ['Model', d.model], ['Vendor / integrator', d.vendor], ['Purchase date', d.purchase_date], ['Purchase cost', d.purchase_cost != null ? fmt.money(d.purchase_cost) : '—'],
      ['Warranty expiry', d.warranty_expiry ? html`${d.warranty_expiry} ${d.warranty_expiry < today ? html`<span class="badge tone-critical subtle">expired</span>` : ''}` : '—'], ['End of life', d.eol_date], ['Monitoring', d.monitored ? 'Enabled' : 'Disabled'], ['Notes', d.notes]])}</div></div>
    <div class="card"><div class="card-head"><h3>${icon('clock', 'sm')}Lifecycle</h3></div><div class="body">
      ${life != null ? html`<div class="small muted">Service life used</div><div class="row" style="margin:6px 0 14px"><div class="meter tone-${life > 1 ? 'critical' : life > 0.8 ? 'warning' : 'good'}" style="flex:1"><span style="width:${Math.min(100, life * 100)}%"></span></div><strong>${Math.round(life * 100)}%</strong></div>` : ''}
      ${kv([['Age', age != null ? `${age.toFixed(1)} years` : '—'], ['Book value (straight-line)', book != null ? fmt.money(book) : '—'], ['Replacement due', d.eol_date || '—']])}
    </div></div></div>`;
}
