// Rooms: estate-wide room status grid / list.
import { api } from '../api.js';
import { html, raw, icon, fmt, pageHeader, readyBadge, healthBadge, empty, mountTable, debounce, formModal, toast, ROOM_TYPES } from '../ui.js';

export default {
  async render(el, ctx) {
    const [rooms0, sites] = await Promise.all([api.get('/rooms'), api.get('/sites')]);
    let rooms = rooms0;
    const st = { q: ctx.query.q || '', site: ctx.query.site || '', type: ctx.query.type || '', health: ctx.query.health || '', view: (() => { try { return localStorage.getItem('roomops.roomsView'); } catch { return null; } })() || 'grid' };
    const devStatus = await api.get('/devices');
    const devByRoom = new Map();
    for (const d of devStatus) { if (!devByRoom.has(d.room_id)) devByRoom.set(d.room_id, []); devByRoom.get(d.room_id).push(d); }

    el.innerHTML = String(html`
      ${pageHeader('Rooms', 'Live status of every meeting space, classroom and auditorium', html`
        <div class="btn-group"><button class="btn ${st.view === 'grid' ? 'on' : ''}" data-view="grid" aria-label="Grid view">${icon('grid', 'sm')}</button><button class="btn ${st.view === 'list' ? 'on' : ''}" data-view="list" aria-label="List view">${icon('menu', 'sm')}</button></div>
        <a class="btn" href="${api.exportUrl('rooms')}">${icon('download', 'sm')}Export</a>
        ${ctx.can('manager') ? html`<button class="btn primary" data-act="add">${icon('plus', 'sm')}Add room</button>` : ''}`)}
      <div class="toolbar">
        <input type="search" id="q" placeholder="Filter rooms…" value="${st.q}" style="width:220px" aria-label="Filter rooms">
        <select id="site" aria-label="Site"><option value="">All sites</option>${sites.map((s) => html`<option value="${s.id}" ${String(st.site) === String(s.id) ? raw('selected') : ''}>${s.name}${ctx.me.user.org_id ? '' : ` — ${s.org_name}`}</option>`)}</select>
        <select id="type" aria-label="Room type"><option value="">All types</option>${ROOM_TYPES.map((t) => html`<option value="${t}" ${st.type === t ? raw('selected') : ''}>${fmt.label(t)}</option>`)}</select>
        <select id="health" aria-label="Health"><option value="">Any health</option>${['healthy', 'warning', 'critical'].map((h) => html`<option value="${h}" ${st.health === h ? raw('selected') : ''}>${fmt.label(h === 'warning' ? 'needs attention' : h)}</option>`)}</select>
        <span class="grow"></span><span class="muted small" id="count"></span>
      </div>
      <div id="rooms-body"></div>`);

    const body = el.querySelector('#rooms-body');
    let table = null;
    const filtered = () => rooms.filter((r) => (!st.q || `${r.name} ${r.building_name} ${r.site_name}`.toLowerCase().includes(st.q.toLowerCase()))
      && (!st.site || String(r.site_id) === String(st.site)) && (!st.type || r.type === st.type) && (!st.health || r.health === st.health));

    const draw = () => {
      const list = filtered();
      el.querySelector('#count').textContent = `${list.length} of ${rooms.length} rooms`;
      if (st.view === 'list') {
        if (!table || !body.querySelector('table')) {
          body.innerHTML = '<div class="card" id="tbl"></div>';
          table = mountTable(body.querySelector('#tbl'), {
            rowHref: (r) => `#/rooms/${r.id}`, rows: list,
            columns: [
              { key: 'name', label: 'Room', render: (r) => html`<div class="cell-main">${r.name}</div><div class="cell-sub">${r.building_name} · Floor ${r.floor}</div>` },
              { key: 'site_name', label: 'Site', render: (r) => html`${r.site_name}${ctx.me.user.org_id ? '' : html`<div class="cell-sub">${r.org_name}</div>`}` },
              { key: 'type', label: 'Type', render: (r) => fmt.label(r.type) },
              { key: 'capacity', label: 'Seats', align: 'right' },
              { key: 'health', label: 'Health', render: (r) => healthBadge(r.health), sort: (r) => ({ critical: 0, warning: 1, healthy: 2 }[r.health]) },
              { key: 'readiness_status', label: 'Readiness', render: (r) => readyBadge(r.readiness_status, r.readiness_score) },
              { key: 'occupied', label: 'Occupancy', render: (r) => (r.occupied ? html`<span class="occ on">${icon('users', 'sm')}${r.people_count}${r.in_call ? ' · in call' : ''}</span>` : html`<span class="muted small">Vacant</span>`) },
              { key: 'device_count', label: 'Devices', align: 'right', render: (r) => html`${r.device_count}${r.offline_count ? html` <span class="tone-text-critical">(${r.offline_count} off)</span>` : ''}` },
              { key: 'open_alerts', label: 'Alerts', align: 'right' },
              { key: 'next_booking_at', label: 'Next meeting', render: (r) => (r.next_booking_at ? fmt.until(r.next_booking_at) : html`<span class="muted">—</span>`) },
            ],
          });
        } else table.setRows(list);
        return;
      }
      table = null;
      body.innerHTML = list.length ? String(html`<div class="room-grid">${list.map((r) => roomTile(r, devByRoom.get(r.id) || []))}</div>`) : String(empty('No rooms match these filters', 'door'));
    };
    draw();

    el.querySelector('#q').addEventListener('input', debounce((e) => { st.q = e.target.value; draw(); }, 150));
    for (const id of ['site', 'type', 'health']) el.querySelector(`#${id}`).addEventListener('change', (e) => { st[id] = e.target.value; draw(); });
    el.addEventListener('click', async (e) => {
      const v = e.target.closest('[data-view]')?.dataset.view;
      if (v) { st.view = v; try { localStorage.setItem('roomops.roomsView', v); } catch { /* ignore */ } el.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === v)); table = null; draw(); }
      if (e.target.closest('[data-act="add"]')) addRoom(sites);
    });

    const reload = debounce(async () => {
      if (document.hidden) return;
      const [r, d] = await Promise.all([api.get('/rooms'), api.get('/devices')]);
      rooms = r; devByRoom.clear();
      for (const x of d) { if (!devByRoom.has(x.room_id)) devByRoom.set(x.room_id, []); devByRoom.get(x.room_id).push(x); }
      draw();
    }, 1200);
    ctx.on('room', reload); ctx.on('alert', reload); ctx.on('readiness', reload);
    ctx.every(30000, reload);
  },
};

function roomTile(r, devs) {
  return html`<a class="card room-tile h-${r.health}" href="#/rooms/${r.id}">
    <div class="rt-head"><div style="min-width:0"><div class="rt-name">${r.name}</div><div class="rt-loc">${r.site_name} · ${r.building_name} · Fl ${r.floor}</div></div>${readyBadge(r.readiness_status, r.readiness_score)}</div>
    <div class="rt-stats"><span>${icon('door', 'sm')}${fmt.label(r.type)}</span><span>${icon('users', 'sm')}${r.capacity}</span>${r.platform && r.platform !== 'None' ? html`<span>${icon('video', 'sm')}${r.platform}</span>` : ''}</div>
    <div class="dev-dots" title="${devs.length} devices">${devs.map((d) => html`<i class="${d.status === 'online' && d.power === 'off' ? 'standby' : d.status}" title="${d.name}: ${d.status}"></i>`)}</div>
    <div class="row between small">
      ${r.occupied ? html`<span class="occ on">${icon('users', 'sm')}In use · ${r.people_count}${r.in_call ? ' · in call' : ''}</span>` : html`<span class="muted">${r.next_booking_at ? `Next meeting ${fmt.until(r.next_booking_at)}` : 'No more meetings today'}</span>`}
      ${r.open_alerts ? html`<span class="badge ${r.critical_alerts ? 'tone-critical' : 'tone-warning'}">${icon('bell', 'xs')}${r.open_alerts}</span>` : ''}
    </div>
    ${r.current_booking ? html`<div class="small sec" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${icon('calendar', 'xs')} ${r.current_booking.title} · until ${fmt.time(r.current_booking.end_at)}</div>` : ''}
  </a>`;
}

async function addRoom(sites) {
  const buildings = sites.flatMap((s) => s.buildings.map((b) => ({ value: b.id, label: `${s.name} — ${b.name}` })));
  await formModal({
    title: 'Add room',
    fields: [
      { name: 'name', label: 'Room name', required: true },
      { name: 'building_id', label: 'Building', type: 'select', options: buildings, required: true },
      { name: 'type', label: 'Room type', type: 'select', options: ROOM_TYPES },
      { name: 'floor', label: 'Floor', type: 'number', min: 0 },
      { name: 'capacity', label: 'Capacity', type: 'number', min: 1 },
      { name: 'platform', label: 'Conferencing platform', type: 'select', options: ['None', 'Microsoft Teams', 'Zoom Rooms', 'Webex', 'Google Meet'] },
    ],
    values: { type: 'conference', floor: 1, capacity: 8, platform: 'Microsoft Teams' },
    submitLabel: 'Create room',
    onSubmit: async (v) => { const r = await api.post('/rooms', v); toast('Room created', 'success'); location.hash = `#/rooms/${r.id}`; },
  });
}
