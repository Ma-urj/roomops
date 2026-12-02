// Service desk: ticket list & board.
import { api } from '../api.js';
import { html, raw, icon, fmt, pageHeader, prioBadge, ticketStatus, mountTable, debounce, toast, formModal, empty } from '../ui.js';
import { refreshCounts } from '../app.js';

const STATUSES = ['new', 'in_progress', 'on_hold', 'resolved', 'closed'];

export default {
  async render(el, ctx) {
    const view = ctx.query.view || 'list';
    const status = ctx.query.status || 'open';
    const [rows0, users] = await Promise.all([api.get('/tickets', { status: view === 'board' ? 'all' : status, limit: 800 }), api.get('/users')]);
    let rows = rows0;
    el.innerHTML = String(html`${pageHeader('Service desk', 'Incidents, requests and changes — synced with your ITSM platform', html`
        <div class="btn-group"><a class="btn ${view === 'list' ? 'on' : ''}" href="#/tickets?view=list">${icon('menu', 'sm')}List</a><a class="btn ${view === 'board' ? 'on' : ''}" href="#/tickets?view=board">${icon('grid', 'sm')}Board</a></div>
        <a class="btn" href="${api.exportUrl('tickets')}">${icon('download', 'sm')}Export</a>
        ${ctx.can('technician') ? html`<button class="btn primary" data-act="new">${icon('plus', 'sm')}New ticket</button>` : ''}`)}
      <div class="toolbar"><input type="search" id="q" placeholder="Search number, title, ITSM ref…" style="width:260px" aria-label="Search tickets">
        ${view === 'list' ? html`<select id="status" aria-label="Status">${[['open', 'Open'], ['all', 'All'], ...STATUSES.map((s) => [s, fmt.label(s)])].map(([k, v]) => html`<option value="${k}" ${status === k ? raw('selected') : ''}>${v}</option>`)}</select>` : ''}
        <select id="prio" aria-label="Priority"><option value="">Any priority</option>${['critical', 'high', 'medium', 'low'].map((p) => html`<option value="${p}">${fmt.label(p)}</option>`)}</select>
        <span class="grow"></span><span class="muted small" id="count"></span></div><div id="body"></div>`);
    const st = { prio: '', q: '' };
    const body = el.querySelector('#body');
    const filtered = () => rows.filter((t) => (!st.prio || t.priority === st.prio) && (!st.q || `${t.number} ${t.title} ${t.external_ref} ${t.room_name}`.toLowerCase().includes(st.q)));
    let table;
    const draw = () => {
      const list = filtered();
      el.querySelector('#count').textContent = `${list.length} tickets`;
      if (view === 'board') {
        const recentClosed = (t) => !['resolved', 'closed'].includes(t.status) || Date.now() - (t.resolved_at || 0) < 7 * 86400000;
        body.innerHTML = String(html`<div class="grid" style="grid-template-columns:repeat(5,minmax(220px,1fr));overflow-x:auto">${STATUSES.map((s) => {
          const col = list.filter((t) => t.status === s && recentClosed(t));
          return html`<div class="card" style="background:var(--surface-2)" data-col="${s}"><div class="card-head"><h3>${ticketStatus(s)}</h3><span class="sub">${col.length}</span></div><div class="body stack" style="gap:8px;min-height:200px">
            ${col.map((t) => html`<a class="card" href="#/tickets/${t.id}" draggable="true" data-tid="${t.id}" style="padding:10px;display:block"><div class="row between"><span class="small muted mono">${t.number}</span>${prioBadge(t.priority)}</div><div style="font-weight:600;margin:4px 0">${t.title}</div><div class="small muted">${t.room_name || t.org_name || ''}${t.assignee_name ? ` · ${t.assignee_name}` : ''}</div>${slaChip(t)}</a>`)}
            ${!col.length ? html`<div class="muted small center" style="padding:20px 0">Empty</div>` : ''}</div></div>`;
        })}</div><p class="small muted" style="margin-top:8px">Drag cards between columns to change status. Resolved/closed columns show the last 7 days.</p>`);
        return;
      }
      if (!table) {
        body.innerHTML = '<div class="card" id="tbl"></div>';
        table = mountTable(body.querySelector('#tbl'), {
          rows: list, rowHref: (t) => `#/tickets/${t.id}`, empty: 'No tickets', pageSize: 60,
          columns: [
            { key: 'number', label: 'Ticket', render: (t) => html`<div class="cell-main mono">${t.number}</div>${t.external_ref ? html`<div class="cell-sub">${t.external_system}: ${t.external_ref}</div>` : ''}` },
            { key: 'title', label: 'Summary', render: (t) => html`<div class="cell-main">${t.title}</div><div class="cell-sub">${fmt.label(t.category)} · via ${t.source} · ${t.requester}</div>` },
            { key: 'room_name', label: 'Location', render: (t) => html`${t.room_name ? html`<a class="link" href="#/rooms/${t.room_id}">${t.room_name}</a>` : '—'}<div class="cell-sub">${t.org_name || ''}</div>` },
            { key: 'priority', label: 'Priority', render: (t) => prioBadge(t.priority), sort: (t) => ({ critical: 0, high: 1, medium: 2, low: 3 }[t.priority]) },
            { key: 'status', label: 'Status', render: (t) => ticketStatus(t.status) },
            { key: 'assignee_name', label: 'Assignee', render: (t) => t.assignee_name || html`<span class="muted">Unassigned</span>` },
            { key: 'sla_due', label: 'SLA', render: (t) => slaChip(t) },
            { key: 'created_at', label: 'Opened', render: (t) => fmt.ago(t.created_at) },
          ],
        });
      } else table.setRows(list);
    };
    draw();
    el.querySelector('#q').addEventListener('input', debounce((e) => { st.q = e.target.value.toLowerCase(); draw(); }, 150));
    el.querySelector('#prio').addEventListener('change', (e) => { st.prio = e.target.value; draw(); });
    el.querySelector('#status')?.addEventListener('change', (e) => { location.hash = `#/tickets?status=${e.target.value}`; });
    el.addEventListener('click', (e) => { if (e.target.closest('[data-act="new"]')) newTicket(users); });
    if (view === 'board' && ctx.can('technician')) {
      el.addEventListener('dragstart', (e) => { const c = e.target.closest('[data-tid]'); if (c) e.dataTransfer.setData('text/plain', c.dataset.tid); });
      el.addEventListener('dragover', (e) => { if (e.target.closest('[data-col]')) e.preventDefault(); });
      el.addEventListener('drop', async (e) => {
        const col = e.target.closest('[data-col]'); if (!col) return;
        e.preventDefault();
        const tid = e.dataTransfer.getData('text/plain');
        await api.put(`/tickets/${tid}`, { status: col.dataset.col });
        rows = await api.get('/tickets', { status: 'all', limit: 800 }); draw(); refreshCounts();
      });
    }
    const reload = debounce(async () => { rows = await api.get('/tickets', { status: view === 'board' ? 'all' : status, limit: 800 }); draw(); }, 800);
    ctx.on('ticket', reload);
  },
};

function slaChip(t) {
  if (['resolved', 'closed'].includes(t.status)) return t.resolved_at && t.resolved_at <= t.sla_due ? html`<span class="badge tone-good subtle">Met</span>` : html`<span class="badge tone-neutral subtle">Missed</span>`;
  const left = t.sla_due - Date.now();
  if (left < 0) return html`<span class="badge tone-critical">Breached ${fmt.dur(-left)}</span>`;
  return html`<span class="badge ${left < 3600000 ? 'tone-warning' : 'tone-neutral'} subtle">${fmt.dur(left)} left</span>`;
}
export { slaChip };

async function newTicket(users) {
  const rooms = await api.get('/rooms');
  await formModal({
    title: 'New ticket', wide: true,
    fields: [
      { name: 'title', label: 'Summary', required: true, full: true },
      { name: 'room_id', label: 'Room', type: 'select', required: true, placeholder: 'Select room…', options: rooms.map((r) => ({ value: r.id, label: `${r.name} — ${r.site_name}` })) },
      { name: 'priority', label: 'Priority', type: 'select', options: ['critical', 'high', 'medium', 'low'] },
      { name: 'category', label: 'Category', type: 'select', options: ['Incident', 'Service request', 'Change request', 'Maintenance'] },
      { name: 'assignee_id', label: 'Assignee', type: 'select', placeholder: 'Unassigned', options: users.map((u) => ({ value: u.id, label: u.name })) },
      { name: 'requester', label: 'Requester' },
      { name: 'description', label: 'Description', type: 'textarea', full: true, rows: 5 },
    ],
    values: { priority: 'medium', category: 'Incident' },
    submitLabel: 'Create ticket',
    onSubmit: async (v) => { if (!v.assignee_id) delete v.assignee_id; const t = await api.post('/tickets', v); toast(`Ticket ${t.number} created`, 'success'); location.hash = `#/tickets/${t.id}`; },
  });
}
export { empty };
