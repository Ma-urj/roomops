// Analytics & reporting: utilization, device usage, performance/service, alerts, energy, assets, ROI.
import { api } from '../api.js';
import { html, raw, icon, fmt, pageHeader, tabs, kpi, mountTable, CAT_LABEL, empty } from '../ui.js';
import { chart, hbars } from '../charts.js';

const RANGES = [[7, '7 days'], [30, '30 days'], [90, '90 days']];

export default {
  async render(el, ctx) {
    const tab = ctx.query.tab || 'utilization';
    const days = Number(ctx.query.days || 30);
    const rangeHref = (d) => `#/analytics?tab=${tab}&days=${d}`;
    el.innerHTML = String(html`${pageHeader('Analytics', 'Workspace usage, technology performance, energy and lifecycle insight')}
      ${tabs([{ key: 'utilization', label: 'Space utilization', icon: 'users' }, { key: 'devices', label: 'Device usage', icon: 'monitor' }, { key: 'performance', label: 'Performance & service', icon: 'activity' },
        { key: 'alerts', label: 'Alerts', icon: 'bell' }, { key: 'energy', label: 'Energy & sustainability', icon: 'leaf' }, { key: 'assets', label: 'Assets & lifecycle', icon: 'tool' }, { key: 'roi', label: 'ROI calculator', icon: 'dollar' }], tab)}
      ${!['assets', 'roi'].includes(tab) ? html`<div class="toolbar"><div class="btn-group">${RANGES.map(([d, l]) => html`<a class="btn sm ${d === days ? 'on' : ''}" href="${rangeHref(d)}">${l}</a>`)}</div><span class="grow"></span>
        ${tab === 'utilization' ? html`<a class="btn sm" href="${api.exportUrl('utilization', { days })}">${icon('download', 'sm')}Export CSV</a>` : ''}${tab === 'energy' ? html`<a class="btn sm" href="${api.exportUrl('energy', { days })}">${icon('download', 'sm')}Export CSV</a>` : ''}${tab === 'alerts' ? html`<a class="btn sm" href="${api.exportUrl('alerts')}">${icon('download', 'sm')}Export CSV</a>` : ''}</div>` : ''}
      <div id="body"></div>`);
    const body = el.querySelector('#body');
    const fn = { utilization, devices, performance, alerts, energy, assets, roi }[tab] || utilization;
    await fn(body, days, ctx);
    ctx.hydrate();
  },
};

const wkLabel = (d) => fmt.dateShort(d);

async function utilization(body, days) {
  const u = await api.get('/analytics/utilization', { days });
  const s = u.summary;
  body.innerHTML = String(html`
    <div class="kpis">
      ${kpi({ label: 'Booking utilization', value: fmt.pct(s.utilization, 1), sub: 'Booked hours ÷ business hours (Mon–Fri 08–18)', ic: 'calendar' })}
      ${kpi({ label: 'Show-up rate', value: fmt.pct(s.occupancy_ratio, 1), sub: 'Occupied ÷ booked time', ic: 'users' })}
      ${kpi({ label: 'Meetings held', value: fmt.num(s.meetings), sub: `${fmt.num(s.hours_booked)} hours booked`, ic: 'video' })}
      ${kpi({ label: 'No-show rate', value: fmt.pct(s.no_show_rate, 1), tone: s.no_show_rate > 15 ? 'warning' : undefined, sub: 'Auto-released after 10 min', ic: 'x' })}
    </div>
    <div class="grid g2">
      <div class="card"><div class="card-head"><h3>Daily utilization</h3><span class="sub">% of business hours</span></div><div class="body">${chart('line', { height: 230, labels: u.daily.map((d) => d.date), xFormat: wkLabel, yFormat: (v) => `${v}%`, valueFormat: (v) => `${v.toFixed(1)}%`, bands: u.daily.filter((d) => d.weekend).map((d) => d.date),
        series: [{ name: 'Booked', values: u.daily.map((d) => d.utilization) }, { name: 'Occupied', values: u.daily.map((d) => d.occupancy) }] })}</div></div>
      <div class="card"><div class="card-head"><h3>When rooms are busiest</h3><span class="sub">avg % of rooms booked, last 4 weeks</span></div><div class="body">${chart('heatmap', { height: 230, rows: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], cols: Array.from({ length: 11 }, (_, i) => `${8 + i}:00`),
        values: [1, 2, 3, 4, 5].map((dow) => u.heatmap[dow].slice(8, 19)), format: (v) => `${v.toFixed(1)}% booked`, valueLabel: 'of rooms' })}</div></div>
      <div class="card"><div class="card-head"><h3>By room type</h3></div><div class="body">${hbars(u.by_type.sort((a, b) => b.utilization - a.utilization).map((t) => ({ label: fmt.label(t.type), value: t.utilization, sub: `${t.rooms} rooms` })), { format: (v) => `${v}%`, max: 100 })}</div></div>
      <div class="card"><div class="card-head"><h3>Least used rooms</h3><span class="sub">candidates to repurpose</span></div><div class="body">${hbars([...u.by_room].sort((a, b) => a.utilization - b.utilization).slice(0, 8).map((r) => ({ label: r.name, value: r.utilization, href: `#/rooms/${r.id}`, sub: fmt.label(r.type) })), { format: (v) => `${v}%`, max: 100, color: 'var(--s2)' })}</div></div>
      <div class="card span-all"><div class="card-head"><h3>All rooms</h3></div><div id="tbl"></div></div>
    </div>`);
  mountTable(body.querySelector('#tbl'), {
    rows: u.by_room, rowHref: (r) => `#/rooms/${r.id}?tab=usage`, initialSort: { key: 'utilization', dir: -1 }, pageSize: 50,
    columns: [
      { key: 'name', label: 'Room', render: (r) => html`<div class="cell-main">${r.name}</div><div class="cell-sub">${r.site_name}</div>` }, { key: 'type', label: 'Type', render: (r) => fmt.label(r.type) },
      { key: 'capacity', label: 'Seats', align: 'right' }, { key: 'meetings', label: 'Meetings', align: 'right' },
      { key: 'utilization', label: 'Utilization', align: 'right', render: (r) => `${r.utilization}%` }, { key: 'occupancy_ratio', label: 'Show-up', align: 'right', render: (r) => `${r.occupancy_ratio}%` },
      { key: 'no_show_rate', label: 'No-shows', align: 'right', render: (r) => `${r.no_show_rate}%` }, { key: 'right_size', label: 'Peak / capacity', align: 'right', render: (r) => (r.right_size != null ? html`<span class="${r.right_size > 100 ? 'tone-text-critical' : r.right_size < 40 ? 'tone-text-warning' : ''}">${r.right_size}%</span>` : '—') },
    ],
  });
}

async function devices(body, days) {
  const d = await api.get('/analytics/devices', { days });
  body.innerHTML = String(html`
    <div class="grid g2">
      <div class="card"><div class="card-head"><h3>Average daily usage by category</h3><span class="sub">hours powered on per device</span></div><div class="body">${hbars(d.by_category.filter((c) => c.avg_hours_per_day < 24).sort((a, b) => b.avg_hours_per_day - a.avg_hours_per_day).map((c) => ({ label: CAT_LABEL[c.category] || c.category, value: c.avg_hours_per_day, sub: `${c.devices}` })), { format: (v) => `${v} h`, max: 24 })}</div></div>
      <div class="card"><div class="card-head"><h3>Fleet uptime</h3><span class="sub">% of monitored time online</span></div><div class="body">${chart('line', { height: 220, labels: d.uptime.map((x) => x.date), xFormat: wkLabel, yMin: Math.max(0, Math.floor(Math.min(...d.uptime.map((x) => x.uptime ?? 100)) - 0.5)), yMax: 100, yFormat: (v) => `${v}%`, valueFormat: (v) => `${v.toFixed(2)}%`, series: [{ name: 'Uptime', values: d.uptime.map((x) => x.uptime) }] })}</div></div>
      <div class="card"><div class="card-head"><h3>Most used devices</h3></div><div class="body">${hbars(d.most_used.map((x) => ({ label: x.name, value: x.hours_per_day, href: `#/devices/${x.id}`, sub: x.room_name })), { format: (v) => `${v} h/day`, max: 24 })}</div></div>
      <div class="card"><div class="card-head"><h3>Least used devices</h3><span class="sub">underused equipment</span></div><div class="body">${hbars(d.least_used.map((x) => ({ label: x.name, value: x.hours_per_day, href: `#/devices/${x.id}`, sub: x.room_name })), { format: (v) => `${v} h/day`, max: 24, color: 'var(--s2)' })}</div></div>
      <div class="card"><div class="card-head"><h3>Fleet by manufacturer</h3></div><div class="body">${chart('donut', { height: 240, items: d.by_manufacturer.slice(0, 7).map((m) => ({ label: m.manufacturer, value: m.n })).concat(d.by_manufacturer.length > 7 ? [{ label: 'Other', value: d.by_manufacturer.slice(7).reduce((a, m) => a + m.n, 0), color: 'var(--axis)' }] : []), center: { value: d.by_manufacturer.reduce((a, m) => a + m.n, 0), label: 'devices' } })}</div></div>
      <div class="card"><div class="card-head"><h3>Category summary</h3></div><div id="tbl"></div></div>
    </div>`);
  mountTable(body.querySelector('#tbl'), { rows: d.by_category, columns: [{ key: 'category', label: 'Category', render: (c) => CAT_LABEL[c.category] || c.category }, { key: 'devices', label: 'Devices', align: 'right' }, { key: 'avg_hours_per_day', label: 'Avg h/day', align: 'right' }, { key: 'uptime', label: 'Uptime', align: 'right', render: (c) => (c.uptime != null ? `${c.uptime}%` : '—') }, { key: 'energy_kwh', label: 'kWh', align: 'right', render: (c) => fmt.num(c.energy_kwh, 1) }] });
}

async function performance(body, days) {
  const p = await api.get('/analytics/performance', { days });
  const s = p.summary;
  body.innerHTML = String(html`
    <div class="kpis">
      ${kpi({ label: 'Fleet uptime', value: s.uptime != null ? `${s.uptime}%` : '—', tone: s.uptime >= 99.9 ? 'good' : undefined, ic: 'activity' })}
      ${kpi({ label: 'Mean time to resolve', value: fmt.mins(s.mttr_min), sub: `${fmt.num(s.alerts_resolved)} incidents resolved`, ic: 'clock' })}
      ${kpi({ label: 'Mean time between failures', value: s.mtbf_hours ? html`${fmt.num(s.mtbf_hours)}<small>h</small>` : '—', sub: 'per device', ic: 'shield' })}
      ${kpi({ label: 'Resolved automatically', value: fmt.pct(s.auto_resolved_pct, 1), sub: 'Self-healed or auto-cleared', tone: 'good', ic: 'zap' })}
      ${kpi({ label: 'Truck rolls avoided', value: fmt.num(s.truck_rolls_avoided), sub: `≈ ${fmt.money(s.labor_savings)} labor saved`, ic: 'dollar' })}
      ${kpi({ label: 'SLA compliance', value: s.sla_compliance != null ? `${s.sla_compliance}%` : '—', sub: `${s.tickets_resolved}/${s.tickets_opened} tickets resolved`, ic: 'ticket' })}
    </div>
    <div class="grid g2">
      <div class="card"><div class="card-head"><h3>Mean time to resolve</h3><span class="sub">minutes, by day raised</span></div><div class="body">${chart('line', { height: 230, labels: p.mttr.map((x) => x.date), xFormat: wkLabel, valueFormat: (v) => fmt.mins(v), series: [{ name: 'MTTR', values: p.mttr.map((x) => x.mttr_min) }] })}</div></div>
      <div class="card"><div class="card-head"><h3>Share resolved automatically</h3><span class="sub">% of incidents per day</span></div><div class="body">${chart('line', { height: 230, labels: p.mttr.map((x) => x.date), xFormat: wkLabel, yMin: 0, yMax: 100, yFormat: (v) => `${v}%`, valueFormat: (v) => `${v}%`, series: [{ name: 'Automated', values: p.mttr.map((x) => x.auto_pct), color: 'var(--s3)' }] })}</div></div>
      <div class="card"><div class="card-head"><h3>Tickets opened vs resolved</h3></div><div class="body">${chart('bars', { height: 220, labels: p.tickets.map((x) => x.date), xFormat: wkLabel, showTotal: false, series: [{ name: 'Opened', values: p.tickets.map((x) => x.opened) }, { name: 'Resolved', values: p.tickets.map((x) => x.resolved) }] })}</div></div>
      <div class="card"><div class="card-head"><h3>Readiness pass rate</h3></div><div class="body">${p.readiness.length ? chart('line', { height: 220, labels: p.readiness.map((x) => x.date), xFormat: wkLabel, yMin: 0, yMax: 100, yFormat: (v) => `${v}%`, valueFormat: (v) => `${v}%`, series: [{ name: 'Pass rate', values: p.readiness.map((x) => x.pass_rate), color: 'var(--good)' }] }) : empty('No readiness data', 'shield')}</div></div>
      <div class="card span-all"><div class="card-head"><h3>Uptime by site</h3></div><div class="body">${hbars(p.by_site.map((x) => ({ label: x.site, value: x.uptime ?? 0 })), { format: (v) => `${v}%`, max: 100, color: 'var(--good)' })}</div></div>
    </div>`);
}

async function alerts(body, days) {
  const a = await api.get('/analytics/alerts', { days });
  const SEV = { critical: 'var(--critical)', major: 'var(--serious)', warning: 'var(--warning)', info: 'var(--info)' };
  body.innerHTML = String(html`
    <div class="kpis">${['critical', 'major', 'warning', 'info'].map((k) => kpi({ label: fmt.label(k), value: fmt.num(a.by_severity[k] || 0), sub: `of ${fmt.num(a.total)} alerts`, ic: k === 'critical' ? 'octagon' : k === 'info' ? 'info' : 'triangle' }))}</div>
    <div class="grid g2">
      <div class="card span-all"><div class="card-head"><h3>Alerts per day by severity</h3></div><div class="body">${chart('bars', { height: 240, labels: a.daily.map((d) => d.date), xFormat: wkLabel, series: ['critical', 'major', 'warning', 'info'].map((k) => ({ name: fmt.label(k), values: a.daily.map((d) => d[k]), color: SEV[k] })) })}</div></div>
      <div class="card"><div class="card-head"><h3>Devices with the most alerts</h3></div><div class="body">${hbars(a.top_devices.map((d) => ({ label: d.key, value: d.n, href: `#/devices/${d.id}` })), { color: 'var(--s2)' })}</div></div>
      <div class="card"><div class="card-head"><h3>Rooms with the most alerts</h3></div><div class="body">${hbars(a.top_rooms.map((d) => ({ label: d.key, value: d.n, href: `#/rooms/${d.id}` })), { color: 'var(--s2)' })}</div></div>
      <div class="card"><div class="card-head"><h3>Locations with the most alerts</h3></div><div class="body">${hbars(a.top_sites.map((d) => ({ label: d.key, value: d.n })))}</div></div>
      <div class="card"><div class="card-head"><h3>Top alert rules</h3></div><div class="body">${hbars(a.top_rules.map((d) => ({ label: d.key, value: d.n })))}</div></div>
      <div class="card"><div class="card-head"><h3>By device category</h3></div><div class="body">${hbars(a.by_category.map((d) => ({ label: CAT_LABEL[d.key] || d.key, value: d.n })))}</div></div>
      <div class="card"><div class="card-head"><h3>By hour of day</h3></div><div class="body">${chart('bars', { height: 200, labels: a.by_hour.map((_, i) => `${String(i).padStart(2, '0')}:00`), valueFormat: (v) => `${v} alerts`, series: [{ name: 'Alerts', values: a.by_hour }] })}</div></div>
    </div>`);
}

async function energy(body, days) {
  const e = await api.get('/analytics/energy', { days });
  const s = e.summary;
  body.innerHTML = String(html`
    <div class="kpis">
      ${kpi({ label: 'Energy used', value: html`${fmt.num(s.kwh)}<small>kWh</small>`, sub: `${days} days`, ic: 'leaf' })}
      ${kpi({ label: 'Energy cost', value: fmt.money(s.cost, s.currency), sub: `at ${s.cost_per_kwh} ${s.currency} per kWh`, ic: 'dollar' })}
      ${kpi({ label: 'Carbon footprint', value: html`${fmt.num(s.co2_kg)}<small>kg CO₂e</small>`, ic: 'leaf' })}
      ${kpi({ label: 'Reduction from automation', value: fmt.pct(s.reduction_pct, 1), tone: 'good', sub: `${s.baseline_daily_kwh} → ${s.current_daily_kwh} kWh/day since ${s.automation_since}`, ic: 'zap' })}
      ${kpi({ label: 'Projected annual savings', value: fmt.money(s.projected_annual_savings, s.currency), sub: `${fmt.num(s.projected_annual_co2_kg)} kg CO₂e avoided / yr`, tone: 'good', ic: 'dollar' })}
      ${kpi({ label: 'Drawing now', value: html`${fmt.num(s.live_kw, 2)}<small>kW</small>`, sub: s.wasting_now ? html`<span class="tone-text-warning">${s.wasting_now} displays on in empty rooms (${s.wasting_kw} kW)</span>` : 'No waste detected', ic: 'activity' })}
    </div>
    <div class="grid g2">
      <div class="card span-all"><div class="card-head"><h3>Daily consumption</h3><span class="sub">kWh · controllable equipment vs always-on infrastructure</span></div><div class="body">${chart('bars', { height: 240, labels: e.daily.map((d) => d.date), xFormat: wkLabel, valueFormat: (v) => `${fmt.num(v, 1)} kWh`,
        series: [{ name: 'Controllable (displays, projectors, PCs…)', values: e.daily.map((d) => d.controllable_kwh) }, { name: 'Always-on (DSP, network, controllers…)', values: e.daily.map((d) => d.kwh - d.controllable_kwh) }] })}</div></div>
      <div class="card"><div class="card-head"><h3>By category</h3></div><div class="body">${hbars(e.by_category.map((c) => ({ label: CAT_LABEL[c.category] || c.category, value: c.kwh })), { format: (v) => `${fmt.num(v)} kWh`, color: 'var(--s3)' })}</div></div>
      <div class="card"><div class="card-head"><h3>By site</h3></div><div class="body">${hbars(e.by_site.map((c) => ({ label: c.site, value: c.kwh, sub: fmt.money(c.cost, s.currency) })), { format: (v) => `${fmt.num(v)} kWh`, color: 'var(--s3)' })}</div></div>
      <div class="card span-all"><div class="card-head"><h3>Highest-consuming rooms</h3></div><div class="body">${hbars(e.top_rooms.map((r) => ({ label: r.name, value: r.kwh, href: `#/rooms/${r.id}` })), { format: (v) => `${fmt.num(v, 1)} kWh`, color: 'var(--s3)' })}</div></div>
    </div>`);
}

async function assets(body) {
  const a = await api.get('/analytics/assets');
  const s = a.summary;
  const dt = (d) => fmt.date(new Date(d + 'T00:00:00').getTime());
  body.innerHTML = String(html`
    <div class="toolbar"><span class="grow"></span><a class="btn sm" href="${api.exportUrl('devices')}">${icon('download', 'sm')}Export asset register</a></div>
    <div class="kpis">
      ${kpi({ label: 'Managed assets', value: fmt.num(s.total), sub: `avg age ${s.avg_age_years} years`, ic: 'monitor' })}
      ${kpi({ label: 'Purchase value', value: fmt.money(s.value), sub: `Book value ${fmt.money(s.book_value)}`, ic: 'dollar' })}
      ${kpi({ label: 'Under warranty', value: fmt.num(s.warranty_active), sub: `${s.warranty_expiring_90d} expiring in 90 days · ${s.warranty_expired} expired`, ic: 'shield' })}
      ${kpi({ label: 'End of life', value: fmt.num(s.eol_past), tone: s.eol_past ? 'warning' : undefined, sub: `${s.eol_12m} more within 12 months`, ic: 'clock' })}
    </div>
    <div class="grid g2">
      <div class="card"><div class="card-head"><h3>Age profile</h3></div><div class="body">${chart('bars', { height: 220, labels: a.age_buckets.map((b) => b.bucket), valueFormat: (v) => `${v} devices`, series: [{ name: 'Devices', values: a.age_buckets.map((b) => b.count) }] })}</div></div>
      <div class="card"><div class="card-head"><h3>Refresh plan</h3><span class="sub">replacement cost by end-of-life year</span></div><div class="body">${chart('bars', { height: 220, labels: a.refresh_plan.map((r) => r.year), valueFormat: (v) => fmt.money(v), yFormat: (v) => fmt.compact(v), series: [{ name: 'Replacement cost', values: a.refresh_plan.map((r) => r.cost), color: 'var(--s7)' }] })}</div></div>
      <div class="card"><div class="card-head"><h3>Value by category</h3></div><div class="body">${hbars(a.by_category.map((c) => ({ label: CAT_LABEL[c.category] || c.category, value: c.value, sub: `${c.count}` })), { format: (v) => fmt.money(v), color: 'var(--s7)' })}</div></div>
      <div class="card"><div class="card-head"><h3>Warranty expiring · 90 days</h3></div><div class="body" style="padding:6px 0">${a.warranty_expiring.length ? html`<div class="list">${a.warranty_expiring.map((d) => html`<a class="list-item" href="#/devices/${d.id}?tab=asset"><div class="grow"><div class="title">${d.name}</div><div class="meta">${d.manufacturer} ${d.model} · ${d.room_name}</div></div><span class="small">${dt(d.warranty_expiry)}</span></a>`)}</div>` : empty('Nothing expiring soon', 'check-circle')}</div></div>
      <div class="card span-all"><div class="card-head"><h3>End-of-life within 12 months</h3></div><div id="eol"></div></div>
    </div>`);
  mountTable(body.querySelector('#eol'), { rows: a.eol_soon, rowHref: (d) => `#/devices/${d.id}?tab=asset`, columns: [{ key: 'name', label: 'Device', render: (d) => html`<div class="cell-main">${d.name}</div><div class="cell-sub">${d.manufacturer} ${d.model}</div>` }, { key: 'org_name', label: 'Customer' }, { key: 'room_name', label: 'Room' }, { key: 'asset_tag', label: 'Asset tag' }, { key: 'eol_date', label: 'End of life', render: (d) => dt(d.eol_date) }, { key: 'purchase_cost', label: 'Replacement', align: 'right', render: (d) => fmt.money(d.purchase_cost) }] });
}

async function roi(body) {
  const base = await api.get('/analytics/roi');
  const v = { rooms: base.rooms, incidents: base.incidents_month, remote_pct: 65, visit_hours: 1.5, labor_rate: base.labor_rate, truck_roll: base.truck_roll_cost, meeting_cost: 450, meetings_saved_pct: 40,
    energy_per_room_kwh: 3.2, energy_cost: base.energy_cost_kwh, energy_cut_pct: 44, license_per_room: 25 };
  const draw = () => {
    const remote = v.incidents * (v.remote_pct / 100);
    const laborSaved = remote * (v.visit_hours * v.labor_rate + v.truck_roll) * 12;
    const meetingSaved = v.incidents * (v.meetings_saved_pct / 100) * v.meeting_cost * 12;
    const energySaved = v.rooms * v.energy_per_room_kwh * 260 * (v.energy_cut_pct / 100) * v.energy_cost;
    const cost = v.rooms * v.license_per_room * 12;
    const total = laborSaved + meetingSaved + energySaved;
    const roiPct = cost ? ((total - cost) / cost) * 100 : 0;
    const payback = total ? (cost / total) * 12 : 0;
    body.querySelector('#roi-out').innerHTML = String(html`<div class="kpis" style="grid-template-columns:repeat(auto-fill,minmax(200px,1fr))">
      ${kpi({ label: 'Annual savings', value: fmt.money(total, base.currency), tone: 'good', ic: 'dollar' })}
      ${kpi({ label: 'Annual platform cost', value: fmt.money(cost, base.currency), ic: 'tool' })}
      ${kpi({ label: 'Return on investment', value: fmt.pct(roiPct), tone: roiPct > 0 ? 'good' : 'critical', ic: 'chart' })}
      ${kpi({ label: 'Payback period', value: html`${fmt.num(payback, 1)}<small>months</small>`, ic: 'clock' })}</div>
      <div class="card"><div class="card-head"><h3>Savings breakdown</h3></div><div class="body">${hbars([{ label: 'Remote resolution (labor + travel)', value: laborSaved }, { label: 'Meetings rescued from failure', value: meetingSaved }, { label: 'Energy from smart scheduling', value: energySaved }], { format: (x) => fmt.money(x, base.currency), color: 'var(--s3)' })}</div></div>`);
  };
  const inputs = [['rooms', 'Rooms managed', 1], ['incidents', 'AV incidents per month', 1], ['remote_pct', '% resolved remotely / self-healed', 1], ['visit_hours', 'Technician hours per site visit', 0.25], ['labor_rate', 'Technician cost per hour', 1], ['truck_roll', 'Travel cost per visit', 1],
    ['meeting_cost', 'Cost of a failed meeting', 10], ['meetings_saved_pct', '% incidents that would disrupt a meeting', 1], ['energy_per_room_kwh', 'AV energy per room per day (kWh)', 0.1], ['energy_cost', 'Energy cost per kWh', 0.01], ['energy_cut_pct', '% energy cut by automation', 1], ['license_per_room', 'Platform cost per room per month', 1]];
  body.innerHTML = String(html`<div class="grid" style="grid-template-columns:minmax(0,1fr) minmax(0,1.3fr)">
    <div class="card"><div class="card-head"><h3>${icon('sliders', 'sm')}Assumptions</h3><span class="sub">prefilled from your estate</span></div><div class="body"><div class="form-grid" id="roi-in">
      ${inputs.map(([k, l, step]) => html`<div class="field"><label>${l}</label><input type="number" step="${step}" min="0" data-k="${k}" value="${v[k]}"></div>`)}</div>
      <p class="small muted" style="margin-top:12px">Your estate logged ${base.incidents_month} incidents in the last 30 days; ${base.self_healed_month} were self-healed without a visit.</p></div></div>
    <div id="roi-out" class="stack"></div></div>`);
  body.querySelector('#roi-in').addEventListener('input', (e) => { const k = e.target.dataset.k; if (k) { v[k] = Number(e.target.value) || 0; draw(); } });
  draw();
  void raw;
}
