// Room detail: live overview, remote control, schedule, readiness, alerts, usage, documents, panel designer.
import { api } from '../api.js';
import { html, raw, icon, fmt, tabs, readyBadge, healthBadge, sevBadge, alertStatus, ticketStatus, prioBadge, statusBadge, catIcon, empty, kv, toast, confirmDlg, formModal, kpi, debounce, ROOM_TYPES } from '../ui.js';
import { chart } from '../charts.js';
import { deviceCard, liveDeviceCards, commandPanel, bindCommands, documentsSection } from './_shared.js';

export default {
  async render(el, ctx) {
    const id = ctx.params.id;
    const tab = ctx.query.tab || 'overview';
    let r = await api.get(`/rooms/${id}`);
    const header = () => html`
      <div class="breadcrumb"><a href="#/rooms">Rooms</a>${icon('chevron-right', 'xs')}<span>${r.org_name}</span>${icon('chevron-right', 'xs')}<span>${r.site_name}</span>${icon('chevron-right', 'xs')}<span>${r.building_name}</span></div>
      <div class="page-head"><div><h1>${r.name}</h1><p class="sub">${fmt.label(r.type)} · ${r.capacity} seats · Floor ${r.floor}${r.platform !== 'None' ? ` · ${r.platform}` : ''}</p>
        <div class="row wrap" style="margin-top:8px">${healthBadge(r.health)}${readyBadge(r.readiness_status, r.readiness_score)}
          ${r.occupied ? html`<span class="badge tone-accent">${icon('users', 'xs')}In use · ${r.people_count} people${r.in_call ? ' · in call' : ''}</span>` : html`<span class="badge tone-neutral">Vacant</span>`}</div></div>
        <div class="page-actions">${ctx.can('technician') ? html`
          <button class="btn" data-act="power-on">${icon('power', 'sm')}Room on</button><button class="btn" data-act="power-off">${icon('power', 'sm')}Room off</button>
          <button class="btn primary" data-act="readiness">${icon('shield', 'sm')}Run readiness test</button>` : ''}</div></div>
      ${tabs([{ key: 'overview', label: 'Overview' }, { key: 'control', label: 'Control' }, { key: 'schedule', label: 'Schedule', count: r.bookings.filter((b) => b.status !== 'cancelled').length },
        { key: 'readiness', label: 'Readiness' }, { key: 'alerts', label: 'Alerts & tickets', count: r.alerts.filter((a) => a.status !== 'resolved').length }, { key: 'usage', label: 'Usage' },
        { key: 'documents', label: 'Documents' }, ...(ctx.can('manager') ? [{ key: 'panel', label: 'Touch panel' }, { key: 'settings', label: 'Settings' }] : [])], tab)}`;

    const body = () => {
      switch (tab) {
        case 'control': return controlTab(r, ctx);
        case 'schedule': return scheduleTab(r, ctx);
        case 'readiness': return readinessTab(r);
        case 'alerts': return alertsTab(r);
        case 'usage': return usageTab(r);
        case 'documents': return html`<div id="docs"></div>`;
        case 'panel': return panelTab(r);
        case 'settings': return html`<div id="settings"></div>`;
        default: return overviewTab(r);
      }
    };
    const draw = () => {
      el.innerHTML = String(html`${header()}<div id="tab-body">${body()}</div>`);
      ctx.hydrate();
      if (tab === 'overview') liveDeviceCards(el, ctx, r.devices);
      if (tab === 'documents') documentsSection(el.querySelector('#docs'), 'room', r.id, ctx);
      if (tab === 'settings') settingsTab(el.querySelector('#settings'), r, ctx);
      if (tab === 'panel') bindPanel(el, r);
      if (tab === 'control' && ctx.can('technician')) loadControls(el, r);
    };
    draw();
    bindCommands(el, () => reload());

    el.addEventListener('click', async (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (!act) return;
      if (act === 'power-on' || act === 'power-off') {
        const res = await api.post(`/rooms/${r.id}/power`, { state: act === 'power-on' ? 'on' : 'off' });
        const ok = res.results.filter((x) => x.ok).length;
        toast(`Room ${act === 'power-on' ? 'on' : 'off'}: ${ok} device(s) ${res.results.length - ok ? `· ${res.results.length - ok} skipped` : ''}`, 'success');
        reload();
      }
      if (act === 'readiness') {
        const res = await api.post(`/rooms/${r.id}/readiness`);
        toast(`Readiness: ${fmt.label(res.status)} (${res.score}%)`, res.status === 'ready' ? 'success' : res.status === 'degraded' ? 'warning' : 'error');
        location.hash = `#/rooms/${r.id}?tab=readiness`;
        reload();
      }
      if (act === 'book') bookDialog(r, reload);
      if (act === 'cancel-booking') {
        if (!(await confirmDlg('Cancel this booking?', { confirm: 'Cancel booking', danger: true }))) return;
        await api.del(`/bookings/${e.target.closest('[data-id]').dataset.id}`); reload();
      }
      if (act === 'support') {
        const s = await api.post('/support/sessions', { room_id: r.id, issue: 'Proactive check-in from console' });
        location.hash = `#/support/${s.id}`;
      }
    });

    const reload = debounce(async () => { r = await api.get(`/rooms/${id}`); if (!['documents', 'settings', 'panel', 'control'].includes(tab)) draw(); }, 600);
    ctx.on('alert', (a) => { if (a.room_id === r.id) reload(); });
    ctx.on('readiness', (x) => { if (x.room_id === r.id) reload(); });
    ctx.on('room', (x) => { if (x.id === r.id) reload(); });
    ctx.on('booking', (x) => { if (x.room_id === r.id) reload(); });
  },
};

function overviewTab(r) {
  const online = r.devices.filter((d) => d.status === 'online').length;
  const util = r.usage.reduce((a, d) => a + d.booked_min, 0);
  const workdays = r.usage.filter((d) => { const x = new Date(d.date + 'T00:00:00').getDay(); return x >= 1 && x <= 5; }).length || 1;
  const now = Date.now();
  const current = r.bookings.find((b) => b.start_at <= now && b.end_at > now && b.status === 'in_progress');
  const upcoming = r.bookings.filter((b) => b.start_at > now && b.status === 'scheduled').slice(0, 4);
  return html`
    <div class="kpis">
      ${kpi({ label: 'Devices online', value: html`${online}<small>/ ${r.devices.length}</small>`, tone: online === r.devices.length ? 'good' : 'critical', ic: 'wifi' })}
      ${kpi({ label: 'Open alerts', value: r.alerts.filter((a) => a.status !== 'resolved').length, ic: 'bell' })}
      ${kpi({ label: 'Readiness score', value: r.readiness_score != null ? `${r.readiness_score}%` : '—', sub: r.readiness_at ? `Tested ${fmt.ago(r.readiness_at)}` : 'Never tested', ic: 'shield' })}
      ${kpi({ label: 'Utilization · 30d', value: fmt.pct((util / (workdays * 600)) * 100), sub: `${r.usage.reduce((a, d) => a + d.meetings, 0)} meetings`, ic: 'users' })}
    </div>
    <div class="grid" style="grid-template-columns: minmax(0,2fr) minmax(0,1fr)">
      <div class="stack">
        <div class="card"><div class="card-head"><h3>${icon('monitor', 'sm')}Equipment</h3><span class="sub">${r.devices.length} devices · live</span></div>
          <div class="body"><div class="dev-grid">${r.devices.map(deviceCard)}</div></div></div>
        <div class="card"><div class="card-head"><h3>${icon('history', 'sm')}Recent activity</h3></div><div class="body">
          ${r.events.length ? html`<div class="timeline">${r.events.slice(0, 14).map((e) => html`<div class="tl-item ${e.type === 'status' && e.message.includes('offline') ? 'error' : 'ok'}"><div class="row between"><span class="tl-head">${e.device_name || 'Room'}</span><span class="tl-time">${fmt.datetime(e.ts)}</span></div><div class="tl-body">${e.message} <span class="muted">· ${e.actor}</span></div></div>`)}</div>` : empty('No recent activity', 'history')}
        </div></div>
      </div>
      <div class="stack">
        <div class="card"><div class="card-head"><h3>${icon('calendar', 'sm')}Now & next</h3></div><div class="body">
          ${current ? html`<div class="callout good"><strong>${current.title}</strong><div class="small">${current.organizer} · until ${fmt.time(current.end_at)} · ${current.attendees} invited</div></div>` : html`<div class="muted small">No meeting in progress.</div>`}
          <div style="margin-top:10px">${upcoming.length ? upcoming.map((b) => html`<div class="list-item" style="padding:8px 0"><div class="grow"><div class="title">${b.title}</div><div class="meta">${fmt.time(b.start_at)}–${fmt.time(b.end_at)} · ${b.organizer}</div></div><span class="small muted">${fmt.until(b.start_at)}</span></div>`) : html`<div class="muted small">Nothing else booked today.</div>`}</div>
        </div></div>
        <div class="card"><div class="card-head"><h3>${icon('info', 'sm')}Details</h3></div><div class="body">${kv([['Organization', r.org_name], ['Site', r.site_name], ['Building', `${r.building_name}, floor ${r.floor}`], ['Type', fmt.label(r.type)], ['Capacity', r.capacity], ['Platform', r.platform], ['Room ID', r.id]])}</div></div>
        <div class="card"><div class="card-head"><h3>${icon('headset', 'sm')}Support</h3></div><div class="body"><p class="small sec">Open a live session with this room's panel to guide users and control equipment.</p><button class="btn sm" data-act="support">${icon('message', 'sm')}Start support session</button></div></div>
      </div>
    </div>`;
}

function controlTab(r, ctx) {
  if (!ctx.can('technician')) return html`<div class="callout">Remote control requires the technician role.</div>`;
  return html`<div class="stack">
    <div class="callout">Commands are sent to devices through the site gateway. Dangerous commands (reboot, outlet off) ask for confirmation.</div>
    ${r.devices.map((d) => html`<div class="card"><div class="card-head"><h3>${catIcon(d.category, 'sm')}<a href="#/devices/${d.id}">${d.name}</a></h3>${statusBadge(d.status, d.power)}</div>
      <div class="body" id="ctl-${d.id}"><div class="muted small">Loading commands…</div></div></div>`)}
  </div>`;
}

function scheduleTab(r, ctx) {
  const days = {};
  for (const b of r.bookings) (days[new Date(b.start_at).toDateString()] ||= []).push(b);
  return html`<div class="card"><div class="card-head"><h3>${icon('calendar', 'sm')}Bookings · today & tomorrow</h3>${ctx.can('technician') ? html`<button class="btn sm primary" data-act="book">${icon('plus', 'sm')}Book room</button>` : ''}</div>
    <div class="body">${Object.keys(days).length ? Object.entries(days).map(([day, list]) => html`<div class="section-title">${day}</div>
      <div class="table-wrap"><table class="table"><thead><tr><th>Time</th><th>Meeting</th><th>Organizer</th><th class="right">Invited</th><th>Source</th><th>Status</th><th></th></tr></thead><tbody>
      ${list.map((b) => html`<tr data-id="${b.id}"><td class="nowrap">${fmt.time(b.start_at)} – ${fmt.time(b.end_at)}</td><td class="cell-main">${b.title}</td><td>${b.organizer}</td><td class="right">${b.attendees}</td><td class="small muted">${b.source}</td>
        <td>${b.status === 'released' ? html`<span class="badge tone-warning subtle">Released (no-show)</span>` : html`<span class="badge tone-${b.status === 'in_progress' ? 'good' : b.status === 'cancelled' ? 'neutral' : 'info'} subtle">${fmt.label(b.status)}</span>`}</td>
        <td class="right">${b.status === 'scheduled' && ctx.can('technician') ? html`<button class="btn xs ghost" data-act="cancel-booking">Cancel</button>` : ''}</td></tr>`)}</tbody></table></div>`) : empty('No bookings today or tomorrow', 'calendar')}</div></div>`;
}

function readinessTab(r) {
  const res = r.readiness;
  return html`<div class="grid" style="grid-template-columns:minmax(0,2fr) minmax(0,1fr)">
    <div class="card"><div class="card-head"><h3>${icon('shield', 'sm')}Latest test</h3>${res ? html`<span class="sub">${fmt.datetime(res.run_at)} · ${fmt.label(res.trigger)} · ${fmt.dur(res.duration_ms)}</span>` : ''}</div>
      <div class="body">${res && res.checks?.length ? html`<div class="row" style="margin-bottom:12px">${readyBadge(res.status, res.score)}<span class="small muted">${res.checks.reduce((a, d) => a + d.checks.length, 0)} checks across ${res.checks.length} devices</span></div>
        ${res.checks.map((d) => html`<div style="margin-bottom:12px"><div class="row" style="margin-bottom:4px">${catIcon(d.category, 'sm')}<strong>${d.device_name}</strong></div>
          ${d.checks.map((c) => html`<div class="check-row"><span class="${c.pass ? 'ok' : 'bad'}">${icon(c.pass ? 'check-circle' : c.critical ? 'octagon' : 'triangle', 'sm')}</span><span style="flex:1">${c.name}${c.critical ? html` <span class="chip">critical</span>` : ''}<div class="small muted">${c.detail}</div></span><span class="small muted">${c.ms} ms</span></div>`)}</div>`)}`
        : empty('No detailed test result yet. Run a readiness test to verify every device end-to-end.', 'shield')}</div></div>
    <div class="card"><div class="card-head"><h3>${icon('history', 'sm')}History</h3></div><div class="body" style="padding:6px 0">
      ${r.readiness_history.length ? html`<div class="list">${r.readiness_history.map((h) => html`<div class="list-item"><div class="grow"><div class="title">${fmt.datetime(h.run_at)}</div><div class="meta">${fmt.label(h.trigger)}</div></div>${readyBadge(h.status, h.score)}</div>`)}</div>` : empty('No history', 'history')}</div></div>
  </div>`;
}

function alertsTab(r) {
  return html`<div class="grid g2">
    <div class="card"><div class="card-head"><h3>${icon('bell', 'sm')}Alerts</h3></div><div class="body" style="padding:6px 0">
      ${r.alerts.length ? html`<div class="list">${r.alerts.map((a) => html`<a class="list-item" href="#/alerts/${a.id}"><span class="sev-bar sev-${a.severity}"></span><div class="grow"><div class="title">${a.title}</div><div class="meta">${fmt.datetime(a.created_at)}${a.resolved_by ? ` · resolved by ${a.resolved_by}` : ''}</div></div>${alertStatus(a.status)}</a>`)}</div>` : empty('No alerts', 'check-circle')}</div></div>
    <div class="card"><div class="card-head"><h3>${icon('ticket', 'sm')}Tickets</h3></div><div class="body" style="padding:6px 0">
      ${r.tickets.length ? html`<div class="list">${r.tickets.map((t) => html`<a class="list-item" href="#/tickets/${t.id}"><div class="grow"><div class="title">${t.number} · ${t.title}</div><div class="meta">${fmt.datetime(t.created_at)}</div></div>${prioBadge(t.priority)}${ticketStatus(t.status)}</a>`)}</div>` : empty('No tickets', 'ticket')}</div></div>
  </div>`;
}

function usageTab(r) {
  const u = r.usage;
  return html`<div class="grid g2">
    <div class="card"><div class="card-head"><h3>Booked vs occupied · 30 days</h3><span class="sub">hours per day</span></div><div class="body">${chart('line', { height: 230, labels: u.map((d) => d.date), xFormat: fmt.dateShort, valueFormat: (v) => `${v.toFixed(1)} h`,
      series: [{ name: 'Booked', values: u.map((d) => d.booked_min / 60) }, { name: 'Occupied', values: u.map((d) => d.occupied_min / 60) }] })}</div></div>
    <div class="card"><div class="card-head"><h3>Meetings & no-shows · 30 days</h3></div><div class="body">${chart('bars', { height: 230, labels: u.map((d) => d.date), xFormat: fmt.dateShort,
      series: [{ name: 'Meetings held', values: u.map((d) => d.meetings) }, { name: 'No-shows', values: u.map((d) => d.no_shows) }] })}</div></div>
    <div class="card span-all"><div class="card-head"><h3>Right-sizing</h3></div><div class="body">${kv([['Capacity', r.capacity], ['Peak attendance (30d)', Math.max(0, ...u.map((d) => d.peak_people))], ['Average peak', fmt.num(u.filter((d) => d.peak_people).reduce((a, d) => a + d.peak_people, 0) / Math.max(1, u.filter((d) => d.peak_people).length), 1)], ['Total no-shows', u.reduce((a, d) => a + d.no_shows, 0)]])}</div></div>
  </div>`;
}

function panelTab(r) {
  const L = { theme: 'dark', show_schedule: true, show_volume: true, show_sources: true, show_camera: true, show_lighting: true, show_help: true, welcome: `Welcome to ${r.name}`, buttons: [], ...(r.panel_layout || {}) };
  const url = `/panel.html?t=${encodeURIComponent(r.panel_token)}`;
  return html`<div class="grid" style="grid-template-columns:minmax(0,1fr) minmax(0,1.3fr)">
    <div class="card"><div class="card-head"><h3>${icon('tablet', 'sm')}Panel designer</h3></div><div class="body">
      <form id="panel-form" class="form-grid" onsubmit="return false">
        <div class="field full"><label>Welcome text</label><input name="welcome" value="${L.welcome}"></div>
        <div class="field"><label>Theme</label><select name="theme">${['dark', 'light'].map((t) => html`<option ${L.theme === t ? raw('selected') : ''}>${t}</option>`)}</select></div>
        <div class="field"><label>Accent colour</label><input name="accent" type="color" value="${L.accent || '#5b6cff'}" style="padding:2px"></div>
        ${[['show_schedule', 'Meeting schedule'], ['show_sources', 'Source selection'], ['show_volume', 'Volume & mute'], ['show_camera', 'Camera presets'], ['show_lighting', 'Lighting & shades'], ['show_help', 'Help button']].map(([k, label]) => html`<label class="switch"><input type="checkbox" name="${k}" ${L[k] ? raw('checked') : ''}><span class="slider"></span><span class="switch-label">${label}</span></label>`)}
        <div class="field full"><label>Custom buttons <span class="muted">(one per line: Label | device category | command)</span></label>
          <textarea name="buttons" rows="4" placeholder="Presentation mode | dsp | recall_preset:Presentation">${(L.buttons || []).map((b) => `${b.label} | ${b.category} | ${b.command}${b.param ? ':' + b.param : ''}`).join('\n')}</textarea></div>
      </form>
      <div class="row" style="margin-top:12px"><button class="btn primary" data-panel-save>${icon('check', 'sm')}Save & publish</button><a class="btn" href="${url}" target="_blank" rel="noopener">${icon('external', 'sm')}Open panel</a><button class="btn ghost" data-panel-rotate>${icon('key', 'sm')}Rotate access link</button></div>
      <hr><div class="small muted">Deploy this panel to any touch screen, tablet or browser in kiosk mode using the room's private link. Rotating the link immediately disconnects old panels.</div>
      <div class="row" style="margin-top:8px"><input readonly value="${location.origin}${url}" style="flex:1" aria-label="Panel URL"><button class="btn sm" data-copy="${location.origin}${url}">${icon('copy', 'sm')}Copy</button></div>
    </div></div>
    <div class="card"><div class="card-head"><h3>Live preview</h3><span class="sub">Interacts with real (simulated) devices</span></div><div class="body"><div class="panel-preview"><iframe id="panel-frame" src="${url}" title="Room panel preview"></iframe></div></div></div>
  </div>`;
}

function bindPanel(el, r) {
  el.querySelector('[data-panel-save]')?.addEventListener('click', async () => {
    const f = el.querySelector('#panel-form');
    const layout = { welcome: f.welcome.value, theme: f.theme.value, accent: f.accent.value };
    for (const k of ['show_schedule', 'show_sources', 'show_volume', 'show_camera', 'show_lighting', 'show_help']) layout[k] = f[k].checked;
    layout.buttons = f.buttons.value.split('\n').map((ln) => ln.split('|').map((x) => x.trim())).filter((p) => p.length >= 3 && p[0]).map(([label, category, cmd]) => { const [command, param] = cmd.split(':'); return { label, category, command, param }; });
    await api.put(`/rooms/${r.id}/panel`, { layout });
    toast('Panel published', 'success');
    el.querySelector('#panel-frame').contentWindow.location.reload();
  });
  el.querySelector('[data-panel-rotate]')?.addEventListener('click', async () => {
    if (!(await confirmDlg('Generate a new panel link? Existing panels using the old link will stop working.', { confirm: 'Rotate link' }))) return;
    await api.post(`/rooms/${r.id}/panel/token`);
    toast('New panel link generated', 'success');
    location.reload();
  });
  el.querySelector('[data-copy]')?.addEventListener('click', (e) => { navigator.clipboard?.writeText(e.currentTarget.dataset.copy); toast('Link copied', 'success'); });
}

async function settingsTab(el, r, ctx) {
  const sites = await api.get('/sites');
  const buildings = sites.flatMap((s) => s.buildings.map((b) => ({ value: b.id, label: `${s.name} — ${b.name}` })));
  el.innerHTML = String(html`<div class="card" style="max-width:720px"><div class="card-head"><h3>Room settings</h3></div><div class="body">
    <form class="form-grid" id="rs" onsubmit="return false">
      <div class="field"><label>Name</label><input name="name" value="${r.name}"></div>
      <div class="field"><label>Building</label><select name="building_id">${buildings.map((b) => html`<option value="${b.value}" ${b.value === r.building_id ? raw('selected') : ''}>${b.label}</option>`)}</select></div>
      <div class="field"><label>Type</label><select name="type">${ROOM_TYPES.map((t) => html`<option value="${t}" ${t === r.type ? raw('selected') : ''}>${fmt.label(t)}</option>`)}</select></div>
      <div class="field"><label>Floor</label><input name="floor" type="number" value="${r.floor}"></div>
      <div class="field"><label>Capacity</label><input name="capacity" type="number" value="${r.capacity}"></div>
      <div class="field"><label>Conferencing platform</label><select name="platform">${['None', 'Microsoft Teams', 'Zoom Rooms', 'Webex', 'Google Meet'].map((p) => html`<option ${p === r.platform ? raw('selected') : ''}>${p}</option>`)}</select></div>
      <div class="field full"><label>Notes</label><textarea name="notes" rows="3">${r.notes || ''}</textarea></div>
    </form>
    <div class="row" style="margin-top:14px"><button class="btn primary" id="rs-save">Save changes</button><span class="grow"></span>${ctx.can('admin') ? html`<button class="btn danger" id="rs-del">${icon('trash', 'sm')}Delete room</button>` : ''}</div>
  </div></div>`);
  el.querySelector('#rs-save').onclick = async () => {
    const f = el.querySelector('#rs');
    await api.put(`/rooms/${r.id}`, { name: f.name.value, building_id: Number(f.building_id.value), type: f.type.value, floor: Number(f.floor.value), capacity: Number(f.capacity.value), platform: f.platform.value, notes: f.notes.value });
    toast('Room updated', 'success');
    ctx.refresh();
  };
  el.querySelector('#rs-del')?.addEventListener('click', async () => {
    if (!(await confirmDlg(`Delete ${r.name} and its ${r.devices.length} devices? This cannot be undone.`, { danger: true, confirm: 'Delete room' }))) return;
    await api.del(`/rooms/${r.id}?force=1`);
    toast('Room deleted', 'success');
    location.hash = '#/rooms';
  });
}

async function bookDialog(r, done) {
  const start = new Date(Math.ceil(Date.now() / 900000) * 900000);
  const pad = (n) => String(n).padStart(2, '0');
  const local = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  await formModal({
    title: `Book ${r.name}`,
    fields: [{ name: 'title', label: 'Meeting title', required: true, full: true }, { name: 'start', label: 'Start', type: 'datetime-local', required: true }, { name: 'duration', label: 'Duration (minutes)', type: 'number', min: 15, step: 15 }, { name: 'attendees', label: 'Attendees', type: 'number', min: 1 }, { name: 'organizer', label: 'Organizer' }],
    values: { start: local(start), duration: 30, attendees: 4 },
    submitLabel: 'Book',
    onSubmit: async (v) => {
      const s = new Date(v.start).getTime();
      await api.post('/bookings', { room_id: r.id, title: v.title, start_at: s, end_at: s + (v.duration || 30) * 60000, attendees: v.attendees, organizer: v.organizer || undefined });
      toast('Room booked', 'success');
      done();
    },
  });
}

// Load per-device command definitions for the Control tab after render.
async function loadControls(el, r) {
  for (const d of r.devices) {
    const box = el.querySelector(`#ctl-${d.id}`);
    if (!box) continue;
    try {
      const full = await api.get(`/devices/${d.id}`);
      box.innerHTML = String(commandPanel(full, full.commands));
    } catch (e) { box.textContent = e.message; }
  }
}
