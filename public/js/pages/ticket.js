// Ticket detail with conversation, status workflow and ITSM sync info.
import { api } from '../api.js';
import { html, raw, icon, fmt, prioBadge, ticketStatus, statusBadge, kv, toast, md } from '../ui.js';
import { slaChip } from './tickets.js';
import { refreshCounts } from '../app.js';

export default {
  async render(el, ctx) {
    const [t, users] = await Promise.all([api.get(`/tickets/${ctx.params.id}`), api.get('/users')]);
    const canEdit = ctx.can('technician');
    el.innerHTML = String(html`
      <div class="breadcrumb"><a href="#/tickets">Service desk</a>${icon('chevron-right', 'xs')}<span class="mono">${t.number}</span></div>
      <div class="page-head"><div><h1>${t.title}</h1><div class="row wrap" style="margin-top:8px">${prioBadge(t.priority)}${ticketStatus(t.status)}${slaChip(t)}<span class="small muted">Opened ${fmt.datetime(t.created_at)} by ${t.requester}</span></div></div>
        <div class="page-actions">${canEdit && !['resolved', 'closed'].includes(t.status) ? html`<button class="btn primary" data-status="resolved">${icon('check-circle', 'sm')}Resolve</button>` : ''}${canEdit && ['resolved', 'closed'].includes(t.status) ? html`<button class="btn" data-status="in_progress">Reopen</button>` : ''}</div></div>
      <div class="grid" style="grid-template-columns:minmax(0,2fr) minmax(0,1fr)">
        <div class="stack">
          <div class="card"><div class="card-head"><h3>Description</h3></div><div class="body">${t.description ? md(t.description) : html`<span class="muted">No description</span>`}</div></div>
          <div class="card"><div class="card-head"><h3>${icon('message', 'sm')}Activity</h3><span class="sub">${t.comments.length} entries</span></div><div class="body">
            <div class="timeline">${t.comments.map((c) => html`<div class="tl-item ${c.internal ? '' : 'ok'}"><div class="row between"><span class="tl-head">${c.author}${c.internal ? html` <span class="chip">internal</span>` : ''}</span><span class="tl-time">${fmt.datetime(c.created_at)}</span></div><div class="tl-body" style="white-space:pre-wrap">${c.body}</div></div>`)}</div>
            ${canEdit ? html`<form id="comment" style="margin-top:10px" onsubmit="return false"><textarea name="body" rows="3" placeholder="Add an update…" style="width:100%"></textarea>
              <div class="row" style="margin-top:8px"><label class="row small"><input type="checkbox" name="internal"> Internal note</label><span class="grow"></span><button class="btn primary sm" type="submit">${icon('send', 'sm')}Post</button></div></form>` : ''}
          </div></div>
        </div>
        <div class="stack">
          <div class="card"><div class="card-head"><h3>Properties</h3></div><div class="body">
            ${canEdit ? html`<div class="form-grid" style="grid-template-columns:1fr">
              <div class="field"><label>Status</label><select id="f-status">${['new', 'in_progress', 'on_hold', 'resolved', 'closed'].map((s) => html`<option value="${s}" ${s === t.status ? raw('selected') : ''}>${fmt.label(s)}</option>`)}</select></div>
              <div class="field"><label>Priority</label><select id="f-priority">${['critical', 'high', 'medium', 'low'].map((s) => html`<option value="${s}" ${s === t.priority ? raw('selected') : ''}>${fmt.label(s)}</option>`)}</select></div>
              <div class="field"><label>Assignee</label><select id="f-assignee"><option value="">Unassigned</option>${users.map((u) => html`<option value="${u.id}" ${u.id === t.assignee_id ? raw('selected') : ''}>${u.name}</option>`)}</select></div></div><hr>` : ''}
            ${kv([['Organization', t.org_name], ['Room', t.room_name ? html`<a class="link" href="#/rooms/${t.room_id}">${t.room_name}</a>` : '—'], ['Device', t.device_name ? html`<a class="link" href="#/devices/${t.device_id}">${t.device_name}</a> ${t.device ? statusBadge(t.device.status, t.device.power) : ''}` : '—'],
              ['Alert', t.alert ? html`<a class="link" href="#/alerts/${t.alert.id}">#${t.alert.id} (${t.alert.status})</a>` : '—'], ['Category', t.category], ['Source', fmt.label(t.source)], ['SLA due', fmt.datetime(t.sla_due)], ['Resolved', t.resolved_at ? fmt.datetime(t.resolved_at) : '—']])}</div></div>
          <div class="card"><div class="card-head"><h3>${icon('link', 'sm')}ITSM sync</h3></div><div class="body">${t.external_ref ? html`<div class="row"><span class="badge tone-good">${icon('check', 'xs')}Synced</span><span>${t.external_system}</span></div><div class="mono" style="margin-top:6px">${t.external_ref}</div>` : html`<div class="muted small">Not linked to an external ITSM record. Enable a ServiceNow, Jira, Zendesk or Freshservice integration to sync automatically.</div>`}</div></div>
        </div>
      </div>`);
    const save = async (patch) => { await api.put(`/tickets/${t.id}`, patch); toast('Ticket updated', 'success'); refreshCounts(); ctx.refresh(); };
    el.querySelector('#f-status')?.addEventListener('change', (e) => save({ status: e.target.value }));
    el.querySelector('#f-priority')?.addEventListener('change', (e) => save({ priority: e.target.value }));
    el.querySelector('#f-assignee')?.addEventListener('change', (e) => save({ assignee_id: e.target.value ? Number(e.target.value) : null }));
    el.querySelectorAll('[data-status]').forEach((b) => b.addEventListener('click', () => save({ status: b.dataset.status })));
    el.querySelector('#comment')?.addEventListener('submit', async (e) => {
      const f = e.target;
      if (!f.body.value.trim()) return;
      await api.post(`/tickets/${t.id}/comments`, { body: f.body.value, internal: f.internal.checked });
      ctx.refresh();
    });
    ctx.on('ticket', (x) => { if (x.id === t.id && x.external_ref) ctx.refresh(); });
  },
};
