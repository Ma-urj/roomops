// Schedule: day timeline of bookings across rooms, with readiness risk and booking management.
import { api } from '../api.js';
import { html, raw, icon, fmt, pageHeader, toast, formModal, modal, readyBadge, ROOM_TYPES } from '../ui.js';

const START_H = 7; const END_H = 20;

export default {
  async render(el, ctx) {
    const day = ctx.query.date ? new Date(ctx.query.date + 'T00:00:00') : new Date(new Date().setHours(0, 0, 0, 0));
    const from = day.getTime();
    const to = from + 86400000;
    const st = { site: ctx.query.site || '', type: ctx.query.type || '' };
    const [rooms, bookings, sites] = await Promise.all([api.get('/rooms'), api.get('/bookings', { from, to }), api.get('/sites')]);
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const shift = (n) => { const d = new Date(day); d.setDate(d.getDate() + n); return iso(d); };
    const visRooms = rooms.filter((r) => (!st.site || String(r.site_id) === st.site) && (!st.type || r.type === st.type));
    const byRoom = new Map();
    for (const b of bookings) { if (!byRoom.has(b.room_id)) byRoom.set(b.room_id, []); byRoom.get(b.room_id).push(b); }
    const pct = (ts) => Math.max(0, Math.min(100, ((ts - from) / 3600000 - START_H) / (END_H - START_H) * 100));
    const now = Date.now();
    const total = bookings.filter((b) => b.status !== 'cancelled').length;
    const noShows = bookings.filter((b) => b.status === 'released').length;

    el.innerHTML = String(html`${pageHeader('Schedule', `${day.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })} · ${total} meetings · ${noShows} released no-shows`, html`
      <div class="btn-group"><a class="btn" href="#/schedule?date=${shift(-1)}" aria-label="Previous day">${icon('chevron-left', 'sm')}</a><a class="btn" href="#/schedule">Today</a><a class="btn" href="#/schedule?date=${shift(1)}" aria-label="Next day">${icon('chevron-right', 'sm')}</a></div>
      <input type="date" id="date" value="${iso(day)}" aria-label="Date">
      ${ctx.can('technician') ? html`<button class="btn primary" data-act="book">${icon('plus', 'sm')}New booking</button>` : ''}`)}
      <div class="toolbar"><select id="site" aria-label="Site"><option value="">All sites</option>${sites.map((s) => html`<option value="${s.id}" ${st.site === String(s.id) ? raw('selected') : ''}>${s.name}</option>`)}</select>
        <select id="type" aria-label="Room type"><option value="">All room types</option>${ROOM_TYPES.map((t) => html`<option value="${t}" ${st.type === t ? raw('selected') : ''}>${fmt.label(t)}</option>`)}</select>
        <span class="grow"></span><span class="small muted">Bookings sync from Microsoft 365 / Google Workspace room calendars. Unattended bookings auto-release after 10 minutes.</span></div>
      <div class="card sched"><div class="sched-grid">
        <div class="sched-row head"><div class="sched-room"><span>Room</span></div><div class="sched-track">${Array.from({ length: END_H - START_H }, (_, i) => html`<div class="sched-hour" style="left:${(i / (END_H - START_H)) * 100}%">${String(START_H + i).padStart(2, '0')}:00</div>`)}</div></div>
        ${visRooms.map((r) => html`<div class="sched-row"><div class="sched-room"><a href="#/rooms/${r.id}">${r.name}</a><span>${fmt.label(r.type)} · ${r.capacity} · ${r.readiness_status ? fmt.label(r.readiness_status) : 'untested'}</span></div>
          <div class="sched-track">${Array.from({ length: END_H - START_H }, (_, i) => html`<div class="sched-hour" style="left:${(i / (END_H - START_H)) * 100}%"></div>`)}
            ${now >= from && now < to ? html`<div class="sched-now" style="left:${pct(now)}%"></div>` : ''}
            ${(byRoom.get(r.id) || []).map((b) => html`<div class="bk ${b.status} ${r.readiness_status === 'not_ready' && b.status === 'scheduled' ? 'risk' : ''}" data-bk="${b.id}" style="left:${pct(b.start_at)}%;width:${Math.max(0.8, pct(b.end_at) - pct(b.start_at))}%" title="${b.title} · ${fmt.time(b.start_at)}–${fmt.time(b.end_at)} · ${b.organizer}">${b.title}</div>`)}
          </div></div>`)}
      </div></div>`);

    el.querySelector('#date').addEventListener('change', (e) => { location.hash = `#/schedule?date=${e.target.value}`; });
    el.querySelector('#site').addEventListener('change', (e) => { st.site = e.target.value; location.hash = `#/schedule?date=${iso(day)}&site=${st.site}&type=${st.type}`; });
    el.querySelector('#type').addEventListener('change', (e) => { st.type = e.target.value; location.hash = `#/schedule?date=${iso(day)}&site=${st.site}&type=${st.type}`; });
    el.addEventListener('click', async (e) => {
      const bid = e.target.closest('[data-bk]')?.dataset.bk;
      if (bid) {
        const b = bookings.find((x) => x.id === Number(bid));
        const room = rooms.find((r) => r.id === b.room_id);
        const m = modal({ title: b.title, body: html`<dl class="kv"><dt>Room</dt><dd><a class="link" href="#/rooms/${b.room_id}">${b.room_name}</a></dd><dt>When</dt><dd>${fmt.time(b.start_at)} – ${fmt.time(b.end_at)}</dd><dt>Organizer</dt><dd>${b.organizer}</dd><dt>Invited</dt><dd>${b.attendees} (capacity ${b.capacity})</dd><dt>Source</dt><dd>${b.source}</dd><dt>Status</dt><dd>${fmt.label(b.status)}${b.no_show && b.status === 'released' ? ' — nobody showed up' : ''}</dd><dt>Room readiness</dt><dd>${readyBadge(room?.readiness_status, room?.readiness_score)}</dd></dl>`,
          actions: b.status === 'scheduled' && ctx.can('technician') ? [{ label: 'Close', kind: 'ghost', value: null }, { label: 'Cancel booking', kind: 'danger', onClick: async () => { await api.del(`/bookings/${b.id}`); toast('Booking cancelled', 'success'); ctx.refresh(); } }] : [] });
        void m;
      }
      if (e.target.closest('[data-act="book"]')) {
        const pad = (n) => String(n).padStart(2, '0');
        const d = new Date(Math.ceil(Date.now() / 900000) * 900000);
        await formModal({
          title: 'New booking', fields: [{ name: 'room_id', label: 'Room', type: 'select', required: true, options: rooms.map((r) => ({ value: r.id, label: `${r.name} (${r.capacity})` })), full: true },
            { name: 'title', label: 'Title', required: true, full: true }, { name: 'start', label: 'Start', type: 'datetime-local', required: true }, { name: 'duration', label: 'Duration (min)', type: 'number', min: 15, step: 15 }, { name: 'attendees', label: 'Attendees', type: 'number', min: 1 }, { name: 'organizer', label: 'Organizer' }],
          values: { start: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`, duration: 30, attendees: 4 },
          submitLabel: 'Book', onSubmit: async (v) => { const s = new Date(v.start).getTime(); await api.post('/bookings', { room_id: Number(v.room_id), title: v.title, start_at: s, end_at: s + (v.duration || 30) * 60000, attendees: v.attendees, organizer: v.organizer || undefined }); toast('Booked', 'success'); ctx.refresh(); },
        });
      }
    });
    ctx.on('booking', () => ctx.refresh());
  },
};
