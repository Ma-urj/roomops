// Alert detail with timeline, automation runs, and actions.
import { api } from '../api.js';
import { html, icon, fmt, sevBadge, alertStatus, statusBadge, kv, empty, toast, formModal, runBadge } from '../ui.js';
import { refreshCounts } from '../app.js';

export default {
  async render(el, ctx) {
    const a = await api.get(`/alerts/${ctx.params.id}`);
    const users = ctx.can('technician') ? await api.get('/users') : [];
    el.innerHTML = String(html`
      <div class="breadcrumb"><a href="#/alerts">Alerts</a>${icon('chevron-right', 'xs')}<span>#${a.id}</span></div>
      <div class="page-head"><div><h1>${a.title}</h1><p class="sub">${a.message}</p><div class="row wrap" style="margin-top:8px">${sevBadge(a.severity)}${alertStatus(a.status)}<span class="small muted">Raised ${fmt.datetime(a.created_at)} (${fmt.ago(a.created_at)})</span></div></div>
        <div class="page-actions">${ctx.can('technician') && a.status !== 'resolved' ? html`
          ${a.status === 'open' ? html`<button class="btn" data-act="ack">${icon('check', 'sm')}Acknowledge</button>` : ''}
          ${!a.ticket_id ? html`<button class="btn" data-act="ticket">${icon('ticket', 'sm')}Create ticket</button>` : ''}
          <button class="btn primary" data-act="resolve">${icon('check-circle', 'sm')}Resolve</button>` : ''}</div></div>
      <div class="grid" style="grid-template-columns:minmax(0,2fr) minmax(0,1fr)">
        <div class="stack">
          ${a.device ? html`<div class="card"><div class="card-head"><h3>${icon('monitor', 'sm')}Affected device</h3><a class="btn sm" href="#/devices/${a.device_id}">Open device</a></div><div class="body"><div class="row wrap"><strong>${a.device_name}</strong>${statusBadge(a.device.status, a.device.power)}${a.device.fault ? html`<span class="chip">${a.device.fault}</span>` : ''}</div></div></div>` : ''}
          <div class="card"><div class="card-head"><h3>${icon('zap', 'sm')}Automation response</h3></div><div class="body" style="padding:6px 0">
            ${a.runs.length ? html`<div class="list">${a.runs.map((r) => html`<a class="list-item" href="#/automation/${r.workflow_id || ''}?run=${r.id}"><div class="grow"><div class="title">${r.workflow_name}</div><div class="meta">${fmt.datetime(r.started_at)}</div></div>${runBadge(r.status)}</a>`)}</div>` : empty('No workflow ran for this alert', 'zap')}</div></div>
          <div class="card"><div class="card-head"><h3>${icon('history', 'sm')}Device events around this alert</h3></div><div class="body">
            ${a.events.length ? html`<div class="timeline">${a.events.map((e) => html`<div class="tl-item ${e.message.includes('offline') ? 'error' : 'ok'}"><div class="row between"><span class="tl-head">${e.message}</span><span class="tl-time">${fmt.datetime(e.ts)}</span></div><div class="tl-body">${e.type} · ${e.actor}</div></div>`)}</div>` : empty('No related events', 'history')}</div></div>
          <div class="card"><div class="card-head"><h3>${icon('activity', 'sm')}Previous alerts on this device</h3></div><div class="body" style="padding:6px 0">
            ${a.similar.length ? html`<div class="list">${a.similar.map((s) => html`<a class="list-item" href="#/alerts/${s.id}"><div class="grow"><div class="title">${s.title}</div><div class="meta">${fmt.datetime(s.created_at)}${s.resolved_by ? ` · resolved by ${s.resolved_by} in ${fmt.dur(s.resolved_at - s.created_at)}` : ''}</div></div></a>`)}</div>` : empty('First occurrence', 'check-circle')}</div></div>
        </div>
        <div class="stack">
          <div class="card"><div class="card-head"><h3>Details</h3></div><div class="body">${kv([
            ['Organization', a.org_name], ['Location', a.room_name ? html`<a class="link" href="#/rooms/${a.room_id}">${a.room_name}</a>` : '—'], ['Site', a.site_name], ['Rule', a.rule_name],
            ['Assignee', ctx.can('technician') && a.status !== 'resolved' ? html`<select id="assign"><option value="">Unassigned</option>${users.map((u) => html`<option value="${u.id}" ${u.id === a.assignee_id ? 'selected' : ''}>${u.name}</option>`)}</select>` : a.assignee_name || 'Unassigned'],
            ['Ticket', a.ticket_id ? html`<a class="link" href="#/tickets/${a.ticket_id}">${a.ticket_number}</a>` : '—'], ['Acknowledged', a.acknowledged_at ? `${fmt.datetime(a.acknowledged_at)} by ${a.acknowledged_by}` : '—'],
            ['Resolved', a.resolved_at ? `${fmt.datetime(a.resolved_at)} by ${a.resolved_by}` : '—'], ['Resolution', a.resolution], ['Time to resolve', a.resolved_at ? fmt.dur(a.resolved_at - a.created_at) : fmt.dur(Date.now() - a.created_at) + ' (open)']])}</div></div>
          ${a.rule ? html`<div class="card"><div class="card-head"><h3>Rule</h3></div><div class="body"><p class="small sec">${a.rule.description}</p>${kv([['Type', fmt.label(a.rule.type)], ['Severity', a.rule.severity], ['Auto-resolve', a.rule.auto_resolve ? 'Yes' : 'No'], ['Auto-ticket', a.rule.auto_ticket ? 'Yes' : 'No']])}</div></div>` : ''}
        </div>
      </div>`);
    // note: selected attribute above is a plain string inside html`` and is escaped; fix by setting value
    const sel = el.querySelector('#assign');
    if (sel) { sel.value = a.assignee_id || ''; sel.addEventListener('change', async () => { await api.post(`/alerts/${a.id}/assign`, { user_id: sel.value || null }); toast('Assignee updated', 'success'); }); }
    el.addEventListener('click', async (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (!act) return;
      try {
        if (act === 'ack') await api.post(`/alerts/${a.id}/acknowledge`);
        if (act === 'ticket') { const t = await api.post(`/alerts/${a.id}/ticket`); toast(`Ticket ${t.number} created`, 'success'); }
        if (act === 'resolve') {
          const v = await formModal({ title: 'Resolve alert', fields: [{ name: 'resolution', label: 'Resolution note', type: 'textarea', full: true }], submitLabel: 'Resolve' });
          if (!v) return;
          await api.post(`/alerts/${a.id}/resolve`, v);
        }
        refreshCounts(); ctx.refresh();
      } catch (ex) { toast(ex.message, 'error'); }
    });
    ctx.on('alert', (x) => { if (x.id === a.id && (x.resolved || x.status !== a.status)) ctx.refresh(); });
  },
};
