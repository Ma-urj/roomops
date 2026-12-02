// Customizable operations dashboard.
import { api } from '../api.js';
import { html, raw, icon, fmt, kpi, sevBadge, readyBadge, runBadge, pageHeader, empty, toast, debounce, formModal } from '../ui.js';
import { chart, hbars, segbar, sparkline } from '../charts.js';

const SEV_COLORS = { critical: 'var(--critical)', major: 'var(--serious)', warning: 'var(--warning)', info: 'var(--info)' };

const TILES = {
  kpi_ready: { label: 'Rooms ready', w: 'w2', render: (s) => {
    const r = s.kpis.readiness; const total = s.kpis.rooms || 1;
    return kpi({ label: 'Rooms meeting-ready', ic: 'shield', href: '#/readiness', value: html`${r.ready}<small>/ ${s.kpis.rooms}</small>`, tone: r.not_ready ? undefined : 'good',
      sub: html`${segbar([{ label: 'Ready', value: r.ready, color: 'var(--good)' }, { label: 'Degraded', value: r.degraded, color: 'var(--warning)' }, { label: 'Not ready', value: r.not_ready, color: 'var(--critical)' }, { label: 'Untested', value: r.untested, color: 'var(--axis)' }])}<div style="margin-top:6px">${r.not_ready} not ready · ${r.degraded} degraded · ${Math.round((r.ready / total) * 100)}%</div>` });
  } },
  kpi_online: { label: 'Devices online', w: 'w2', render: (s) => kpi({ label: 'Devices online', ic: 'wifi', href: '#/devices',
    value: fmt.pct((s.kpis.devices_online / Math.max(1, s.kpis.devices)) * 100, 1), tone: s.kpis.devices_offline ? undefined : 'good',
    sub: html`${s.kpis.devices_online} of ${s.kpis.devices}${s.kpis.devices_offline ? html` · <span class="tone-text-critical">${s.kpis.devices_offline} offline</span>` : ''}` }) },
  kpi_alerts: { label: 'Open alerts', w: 'w2', render: (s) => {
    const a = s.kpis.alerts;
    return kpi({ label: 'Open alerts', ic: 'bell', href: '#/alerts', value: s.kpis.alerts_total, tone: a.critical ? 'critical' : undefined,
      sub: html`${segbar(Object.entries(a).map(([k, v]) => ({ label: k, value: v, color: SEV_COLORS[k] })))}<div style="margin-top:6px">${a.critical} critical · ${a.major} major · ${a.warning} warning</div>` });
  } },
  kpi_tickets: { label: 'Open tickets', w: 'w2', render: (s) => kpi({ label: 'Open tickets', ic: 'ticket', href: '#/tickets', value: s.kpis.tickets_open,
    sub: s.kpis.tickets_breached ? html`<span class="tone-text-critical">${s.kpis.tickets_breached} past SLA</span>` : 'All within SLA' }) },
  kpi_mttr: { label: 'MTTR (7 days)', w: 'w2', render: (s) => {
    const cur = s.kpis.mttr_min; const prev = s.kpis.mttr_prev_min;
    const delta = cur != null && prev ? Math.round(((cur - prev) / prev) * 100) : null;
    return kpi({ label: 'Mean time to resolve', ic: 'clock', href: '#/analytics?tab=performance', value: fmt.mins(cur),
      delta: delta != null ? { text: `${delta > 0 ? '+' : ''}${delta}% vs previous 7 days`, good: delta <= 0 } : null, sub: `${s.kpis.self_healed_7d} incidents self-healed this week` });
  } },
  kpi_energy: { label: 'Energy today', w: 'w2', render: (s) => kpi({ label: 'Energy today', ic: 'leaf', href: '#/analytics?tab=energy', value: html`${fmt.num(s.kpis.energy_today_kwh, 1)}<small>kWh</small>`,
    sub: `${fmt.num(s.kpis.live_kw, 2)} kW drawing now`, spark: sparkline(s.energy_trend.map((d) => d.kwh), { color: 'var(--s3)' }) }) },
  kpi_utilization: { label: 'Utilization (7 days)', w: 'w2', render: (s) => kpi({ label: 'Room utilization · 7d', ic: 'users', href: '#/analytics?tab=utilization', value: fmt.pct(s.kpis.utilization_7d),
    sub: `${s.kpis.rooms_in_use} rooms in use now`, spark: sparkline(s.utilization_trend.filter((d) => !d.weekend).map((d) => d.booked), { color: 'var(--s1)' }) }) },
  kpi_selfheal: { label: 'Self-healed (7 days)', w: 'w2', render: (s) => kpi({ label: 'Self-healed · 7d', ic: 'zap', href: '#/automation', value: s.kpis.self_healed_7d, tone: 'good', sub: `${s.kpis.automation_runs_24h} automation runs in 24h` }) },
  kpi_support: { label: 'Support queue', w: 'w2', render: (s) => kpi({ label: 'Waiting for support', ic: 'headset', href: '#/support', value: s.kpis.support_waiting, tone: s.kpis.support_waiting ? 'warning' : undefined, sub: s.kpis.support_waiting ? 'Users waiting on a technician' : 'Queue is empty' }) },
  kpi_inuse: { label: 'Rooms in use', w: 'w2', render: (s) => kpi({ label: 'Rooms in use now', ic: 'door', href: '#/rooms', value: html`${s.kpis.rooms_in_use}<small>/ ${s.kpis.rooms}</small>`, sub: 'Live occupancy & meetings' }) },
  site_health: { label: 'Site health', w: 'w6', render: (s) => card('Site health', 'building', html`<div class="table-wrap"><table class="table"><thead><tr><th>Site</th><th class="right">Rooms</th><th>Ready</th><th class="right">Offline</th><th class="right">Alerts</th></tr></thead><tbody>
    ${s.sites.map((x) => html`<tr><td><div class="cell-main">${x.name}</div><div class="cell-sub">${x.org_name}</div></td><td class="right">${x.rooms}</td><td style="min-width:110px"><div class="row">${raw(String(meterHtml(x.rooms ? (x.ready / x.rooms) * 100 : 0)))}<span class="small num">${x.rooms ? Math.round((x.ready / x.rooms) * 100) : 0}%</span></div></td>
      <td class="right ${x.offline ? 'tone-text-critical' : ''}">${x.offline}</td><td class="right">${x.critical ? html`<span class="badge tone-critical">${x.alerts}</span>` : x.alerts}</td></tr>`)}</tbody></table></div>`, '', true) },
  live_alerts: { label: 'Live alerts', w: 'w6', render: (s) => card('Live alerts', 'bell', s.alerts_recent.length ? html`<div class="list">${s.alerts_recent.map((a) => html`<a class="list-item" href="#/alerts/${a.id}"><span class="sev-bar sev-${a.severity}"></span><div class="grow"><div class="title">${a.title}</div><div class="meta">${a.room_name || ''}${a.org_name ? ` · ${a.org_name}` : ''} · ${fmt.ago(a.created_at)}</div></div>${sevBadge(a.severity)}</a>`)}</div>` : empty('No open alerts — all clear', 'check-circle'), html`<a class="btn sm ghost" href="#/alerts">View all</a>`, true) },
  rooms_attention: { label: 'Rooms needing attention', w: 'w6', render: (s) => card('Rooms needing attention', 'door', s.rooms_attention.length ? html`<div class="list">${s.rooms_attention.map((r) => html`<a class="list-item" href="#/rooms/${r.id}"><div class="grow"><div class="title">${r.name}</div><div class="meta">${r.site_name} · ${r.offline ? `${r.offline} device(s) offline · ` : ''}${r.alerts} open alert(s)</div></div>${readyBadge(r.readiness_status, r.readiness_score)}</a>`)}</div>` : empty('Every room is healthy', 'check-circle'), '', true) },
  meetings_at_risk: { label: 'Meetings at risk', w: 'w6', render: (s) => card('Meetings at risk · next 3h', 'calendar', s.meetings_at_risk.length ? html`<div class="list">${s.meetings_at_risk.map((b) => html`<a class="list-item" href="#/rooms/${b.room_id}"><div class="grow"><div class="title">${b.title}</div><div class="meta">${b.room_name} · ${fmt.time(b.start_at)} (${fmt.until(b.start_at)}) · ${b.organizer}</div></div>${b.offline ? html`<span class="badge tone-critical">${b.offline} offline</span>` : readyBadge(b.readiness_status)}</a>`)}</div>` : empty('No upcoming meetings are at risk', 'check-circle'), '', true) },
  alerts_trend: { label: 'Alert trend', w: 'w6', render: (s) => card('Alerts · last 14 days', 'bars', chart('bars', { height: 210, labels: s.alerts_trend.map((d) => d.date), xFormat: fmt.dateShort,
    series: ['critical', 'major', 'warning', 'info'].map((k) => ({ name: fmt.label(k), values: s.alerts_trend.map((d) => d[k]), color: SEV_COLORS[k] })) })) },
  utilization_trend: { label: 'Utilization trend', w: 'w6', render: (s) => card('Utilization · last 14 days', 'users', chart('line', { height: 210, labels: s.utilization_trend.map((d) => d.date), xFormat: fmt.dateShort, yFormat: (v) => `${v}%`, valueFormat: (v) => `${v.toFixed(1)}%`,
    bands: s.utilization_trend.filter((d) => d.weekend).map((d) => d.date), series: [{ name: 'Booked', values: s.utilization_trend.map((d) => d.booked) }, { name: 'Occupied', values: s.utilization_trend.map((d) => d.occupied) }] })) },
  energy_trend: { label: 'Energy trend', w: 'w6', render: (s) => card('Energy · last 14 days', 'leaf', chart('bars', { height: 210, labels: s.energy_trend.map((d) => d.date), xFormat: fmt.dateShort, valueFormat: (v) => `${fmt.num(v, 1)} kWh`, series: [{ name: 'kWh', values: s.energy_trend.map((d) => d.kwh), color: 'var(--s3)' }] })) },
  device_status: { label: 'Device status', w: 'w4', render: (s) => card('Device status', 'monitor', chart('donut', { height: 180, center: { value: s.kpis.devices, label: 'devices' },
    items: [{ label: 'Online', value: s.device_status.online, color: 'var(--good)' }, { label: 'Standby', value: s.device_status.standby, color: 'var(--axis)' }, { label: 'Offline', value: s.device_status.offline, color: 'var(--critical)' }, { label: 'Rebooting', value: s.device_status.rebooting || 0, color: 'var(--warning)' }, { label: 'Updating', value: s.device_status.updating || 0, color: 'var(--info)' }] })) },
  readiness_donut: { label: 'Readiness', w: 'w4', render: (s) => card('Room readiness', 'shield', chart('donut', { height: 180, center: { value: `${Math.round((s.kpis.readiness.ready / Math.max(1, s.kpis.rooms)) * 100)}%`, label: 'ready' },
    items: [{ label: 'Ready', value: s.kpis.readiness.ready, color: 'var(--good)' }, { label: 'Degraded', value: s.kpis.readiness.degraded, color: 'var(--warning)' }, { label: 'Not ready', value: s.kpis.readiness.not_ready, color: 'var(--critical)' }, { label: 'Untested', value: s.kpis.readiness.untested, color: 'var(--axis)' }] })) },
  firmware_compliance: { label: 'Firmware compliance', w: 'w4', render: (s) => card('Firmware compliance', 'chip', chart('donut', { height: 180, center: { value: `${Math.round((s.firmware.current / Math.max(1, s.firmware.current + s.firmware.outdated)) * 100)}%`, label: 'current' },
    items: [{ label: 'Latest firmware', value: s.firmware.current, color: 'var(--s1)' }, { label: 'Update available', value: s.firmware.outdated, color: 'var(--s2)' }] }), html`<a class="btn sm ghost" href="#/firmware">Manage</a>`) },
  automation_activity: { label: 'Automation activity', w: 'w6', render: (s) => card('Automation activity', 'zap', s.runs.length ? html`<div class="list">${s.runs.map((r) => html`<a class="list-item" href="#/automation/${r.workflow_id}"><div class="grow"><div class="title">${r.workflow_name}</div><div class="meta">${r.trigger_info.room_name || r.trigger_info.device_name || fmt.label(r.trigger_info.type)} · ${fmt.ago(r.started_at)}</div></div>${runBadge(r.status)}</a>`)}</div>` : empty('No recent runs', 'zap'), html`<a class="btn sm ghost" href="#/automation?tab=runs">All runs</a>`, true) },
  top_alert_devices: { label: 'Noisiest devices', w: 'w6', render: (s) => card('Noisiest devices · 7 days', 'activity', hbars(s.top_alert_devices.map((d) => ({ label: d.name, value: d.n, href: `#/devices/${d.device_id}` })), { format: (v) => `${v} alerts`, color: 'var(--s2)', empty: 'No alerts this week' })) },
};

function meterHtml(p) { const tone = p >= 90 ? 'good' : p >= 70 ? 'warning' : 'critical'; return `<div class="meter tone-${tone}" style="flex:1"><span style="width:${p}%"></span></div>`; }
function card(title, ic, body, actions = '', flush = false) {
  return html`<div class="card" style="height:100%"><div class="card-head"><h3>${icon(ic, 'sm')}${title}</h3>${actions}</div><div class="body" style="${flush ? 'padding:8px 0 4px' : ''}">${body}</div></div>`;
}

export default {
  async render(el, ctx) {
    let [dashboards, summary] = await Promise.all([api.get('/dashboards'), api.get('/dashboard/summary')]);
    let dash = dashboards[0];
    let editing = false;

    const draw = () => {
      const tiles = dash.tiles.filter((k) => TILES[k]);
      el.innerHTML = String(html`
        ${pageHeader(`Good ${greeting()}, ${ctx.me.user.name.split(' ')[0]}`, `${summary.kpis.rooms} rooms · ${summary.kpis.devices} devices · updated ${fmt.time(Date.now())}`,
          html`${dashboards.length > 1 ? html`<select id="dash-pick">${dashboards.map((d) => html`<option value="${d.id}" ${d.id === dash.id ? raw('selected') : ''}>${d.name}</option>`)}</select>` : ''}
          ${editing ? html`<select id="add-tile"><option value="">+ Add tile…</option>${Object.entries(TILES).filter(([k]) => !dash.tiles.includes(k)).map(([k, t]) => html`<option value="${k}">${t.label}</option>`)}</select>
            <button class="btn ghost" data-act="new-dash">${icon('plus', 'sm')}New dashboard</button><button class="btn primary" data-act="done">${icon('check', 'sm')}Done</button>`
          : html`<button class="btn" data-act="edit">${icon('edit', 'sm')}Customize</button>`}`)}
        <div class="dash-grid">${tiles.map((k) => html`<div class="${TILES[k].w} ${editing ? 'tile-edit' : ''}" data-tile="${k}">${editing ? html`<button class="btn xs tile-remove" data-remove="${k}" aria-label="Remove tile">${icon('x', 'xs')}</button>` : ''}${TILES[k].render(summary)}</div>`)}</div>
        ${!tiles.length ? empty('This dashboard has no tiles. Click Customize to add some.', 'grid') : ''}`);
      ctx.hydrate();
    };
    const save = async () => { dash = await api.put(`/dashboards/${dash.id}`, { tiles: dash.tiles, name: dash.name }); };

    el.onclick = async (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      const rm = e.target.closest('[data-remove]')?.dataset.remove;
      if (rm) { dash.tiles = dash.tiles.filter((t) => t !== rm); await save(); draw(); return; }
      if (act === 'edit') { editing = true; draw(); }
      if (act === 'done') { editing = false; await save(); draw(); toast('Dashboard saved', 'success'); }
      if (act === 'new-dash') {
        const v = await formModal({ title: 'New dashboard', fields: [{ name: 'name', label: 'Name', required: true, full: true }], values: { name: 'My dashboard' }, submitLabel: 'Create' });
        if (!v) return;
        const d = await api.post('/dashboards', { name: v.name, tiles: ['kpi_alerts', 'kpi_online', 'live_alerts'] });
        dashboards.push(d); dash = d; draw();
      }
    };
    el.onchange = async (e) => {
      if (e.target.id === 'add-tile' && e.target.value) { dash.tiles.push(e.target.value); await save(); draw(); }
      if (e.target.id === 'dash-pick') { dash = dashboards.find((d) => d.id === Number(e.target.value)); draw(); }
    };

    draw();
    const reload = debounce(async () => {
      if (editing || document.hidden) return;
      try { summary = await api.get('/dashboard/summary'); draw(); } catch { /* ignore */ }
    }, 1500);
    ctx.every(20000, reload);
    ctx.on('alert', reload);
    ctx.on('readiness', reload);
    ctx.on('workflow_run', reload);
  },
};

function greeting() { const h = new Date().getHours(); return h < 12 ? 'morning' : h < 18 ? 'afternoon' : 'evening'; }
