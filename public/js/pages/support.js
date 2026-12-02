// Remote support console: help-request queue, live chat with the room panel, and in-room device control.
import { api } from '../api.js';
import { html, icon, fmt, pageHeader, statusBadge, catIcon, empty, toast, formModal, sevBadge, confirmDlg } from '../ui.js';
import { commandPanel, bindCommands } from './_shared.js';
import { refreshCounts } from '../app.js';

export default {
  async render(el, ctx) {
    const sid = ctx.params.id ? Number(ctx.params.id) : null;
    let sessions = await api.get('/support/sessions', { status: ctx.query.status || 'active' });
    el.innerHTML = String(html`${pageHeader('Remote support', 'Help requests from room panels — chat with users and fix issues remotely', html`
      <div class="btn-group"><a class="btn ${ctx.query.status !== 'closed' ? 'on' : ''}" href="#/support">Active</a><a class="btn ${ctx.query.status === 'closed' ? 'on' : ''}" href="#/support?status=closed">History</a></div>
      ${ctx.can('technician') ? html`<button class="btn" data-act="open">${icon('plus', 'sm')}Open session with a room</button>` : ''}`)}
      <div class="support-layout"><div class="card" id="queue"></div><div class="card chat" id="chat"></div><div class="stack side-panel" id="side"></div></div>`);

    const drawQueue = () => {
      el.querySelector('#queue').innerHTML = String(html`<div class="card-head"><h3>${icon('headset', 'sm')}Queue</h3><span class="sub">${sessions.length}</span></div>
        <div class="body" style="padding:6px 0">${sessions.length ? html`<div class="list">${sessions.map((s) => html`<a class="list-item" href="#/support/${s.id}${ctx.query.status ? `?status=${ctx.query.status}` : ''}" style="${s.id === sid ? 'background:var(--surface-2)' : ''}">
          <span class="sev-bar ${s.status === 'waiting' ? 'sev-critical' : s.status === 'active' ? 'sev-info' : ''}" style="${s.status === 'closed' ? 'background:var(--axis)' : ''}"></span>
          <div class="grow"><div class="title">${s.room_name}</div><div class="meta">${s.issue}</div><div class="meta">${s.site_name} · ${fmt.ago(s.created_at)}</div></div>
          <span class="badge ${s.status === 'waiting' ? 'tone-critical' : s.status === 'active' ? 'tone-info' : 'tone-neutral'} subtle">${s.status === 'waiting' ? 'Waiting' : s.status === 'active' ? (s.tech_name || 'Active') : 'Closed'}</span></a>`)}</div>`
        : empty(ctx.query.status === 'closed' ? 'No past sessions' : 'No one is waiting for help', 'check-circle')}</div>`);
    };
    drawQueue();

    let session = null;
    const drawChat = () => {
      const chat = el.querySelector('#chat');
      const side = el.querySelector('#side');
      if (!sid || !session) {
        chat.innerHTML = String(empty('Select a session from the queue', 'message'));
        side.innerHTML = String(html`<div class="card"><div class="body"><h3>How it works</h3><p class="small sec" style="margin-top:6px">Users press <strong>Help</strong> on any room touch panel. The request lands here with the room's live equipment status so you can chat, diagnose and fix remotely — without a site visit.</p></div></div>`);
        return;
      }
      const s = session;
      chat.innerHTML = String(html`<div class="card-head"><h3>${s.room_name}</h3><div class="row">
          ${s.status === 'waiting' && ctx.can('technician') ? html`<button class="btn sm primary" data-act="accept">${icon('headset', 'sm')}Accept</button>` : ''}
          ${s.status !== 'closed' && ctx.can('technician') ? html`${!s.ticket_id ? html`<button class="btn sm" data-act="ticket">${icon('ticket', 'sm')}Escalate to ticket</button>` : html`<a class="btn sm" href="#/tickets/${s.ticket_id}">View ticket</a>`}<button class="btn sm" data-act="close">${icon('check', 'sm')}Close</button>` : ''}
          <a class="btn sm ghost" href="#/rooms/${s.room_id}">${icon('door', 'sm')}Room</a></div></div>
        <div class="chat-log" id="log">${s.messages.map((m) => html`<div class="msg ${m.sender}"><div class="who">${m.name} · ${fmt.time(m.created_at)}</div>${m.body}</div>`)}</div>
        ${s.status !== 'closed' && ctx.can('technician') ? html`<form class="chat-input" id="send" onsubmit="return false"><input name="body" placeholder="Reply to the room panel…" autocomplete="off" aria-label="Message"><button class="btn primary" type="submit">${icon('send', 'sm')}Send</button></form>` : ''}`);
      const log = chat.querySelector('#log'); log.scrollTop = log.scrollHeight;
      side.innerHTML = String(html`
        ${s.booking ? html`<div class="card"><div class="body"><div class="small muted">In progress</div><strong>${s.booking.title}</strong><div class="small muted">${s.booking.organizer} · until ${fmt.time(s.booking.end_at)}</div></div></div>` : ''}
        ${s.alerts.length ? html`<div class="card"><div class="card-head"><h3>${icon('bell', 'sm')}Open alerts in room</h3></div><div class="body" style="padding:6px 0"><div class="list">${s.alerts.map((a) => html`<a class="list-item" href="#/alerts/${a.id}"><div class="grow"><div class="title">${a.title}</div></div>${sevBadge(a.severity)}</a>`)}</div></div></div>` : ''}
        <div class="card"><div class="card-head"><h3>${icon('monitor', 'sm')}Room equipment</h3>${ctx.can('technician') ? html`<div class="row"><button class="btn xs" data-act="room-on">${icon('power', 'xs')}On</button><button class="btn xs" data-act="readiness">${icon('shield', 'xs')}Test</button></div>` : ''}</div>
          <div class="body" style="padding:6px 0"><div class="list">${s.devices.map((d) => html`<div class="list-item" style="flex-wrap:wrap"><span class="dev-ico ${d.status === 'offline' ? 'offline' : d.power === 'on' ? 'on' : ''}" style="width:28px;height:28px">${catIcon(d.category, 'sm')}</span><div class="grow"><div class="title"><a href="#/devices/${d.id}">${d.name}</a></div><div class="meta">${d.manufacturer} ${d.model}</div></div>${statusBadge(d.status, d.power)}
            ${ctx.can('technician') && d.status === 'online' ? html`<button class="btn xs ghost" data-ctl="${d.id}" aria-label="Controls">${icon('sliders', 'xs')}</button>` : ''}<div class="ctl-box" id="ctl-${d.id}" style="width:100%"></div></div>`)}</div></div></div>`);
    };

    if (sid) { session = await api.get(`/support/sessions/${sid}`); }
    drawChat();
    bindCommands(el, () => {});

    el.addEventListener('submit', async (e) => {
      if (e.target.id !== 'send') return;
      const input = e.target.body;
      if (!input.value.trim()) return;
      await api.post(`/support/sessions/${sid}/messages`, { body: input.value });
      input.value = '';
    });
    el.addEventListener('click', async (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      const ctl = e.target.closest('[data-ctl]')?.dataset.ctl;
      try {
        if (ctl) {
          const box = el.querySelector(`#ctl-${ctl}`);
          if (box.innerHTML) { box.innerHTML = ''; return; }
          const d = await api.get(`/devices/${ctl}`);
          box.innerHTML = String(html`<div style="padding:8px 0 4px">${commandPanel(d, d.commands.filter((c) => !c.danger), { compact: true })}</div>`);
          return;
        }
        if (!act) return;
        if (act === 'open') {
          const rooms = await api.get('/rooms');
          const v = await formModal({ title: 'Open support session', fields: [{ name: 'room_id', label: 'Room', type: 'select', required: true, options: rooms.map((r) => ({ value: r.id, label: `${r.name} — ${r.site_name}` })), full: true }, { name: 'issue', label: 'Reason', full: true }], submitLabel: 'Open session' });
          if (!v) return;
          const s = await api.post('/support/sessions', v);
          location.hash = `#/support/${s.id}`;
          return;
        }
        if (act === 'accept') await api.post(`/support/sessions/${sid}/accept`);
        if (act === 'close') { if (!(await confirmDlg('Close this support session?', { confirm: 'Close session' }))) return; await api.post(`/support/sessions/${sid}/close`); }
        if (act === 'ticket') { const t = await api.post(`/support/sessions/${sid}/ticket`, {}); toast(`Ticket ${t.number} created`, 'success'); }
        if (act === 'room-on') { const r = await api.post(`/rooms/${session.room_id}/power`, { state: 'on' }); toast(`Room powered on (${r.results.filter((x) => x.ok).length} devices)`, 'success'); }
        if (act === 'readiness') { const r = await api.post(`/rooms/${session.room_id}/readiness`); toast(`Readiness: ${fmt.label(r.status)} (${r.score}%)`, r.status === 'ready' ? 'success' : 'warning'); }
        session = await api.get(`/support/sessions/${sid}`);
        sessions = await api.get('/support/sessions', { status: ctx.query.status || 'active' });
        drawQueue(); drawChat(); refreshCounts();
      } catch (ex) { toast(ex.message, 'error'); }
    });

    ctx.on('support_message', (m) => {
      if (m.session_id !== sid || !session) return;
      session.messages.push(m);
      const log = el.querySelector('#log');
      if (log) {
        const div = document.createElement('div');
        div.className = `msg ${m.sender}`;
        div.innerHTML = String(html`<div class="who">${m.name} · ${fmt.time(m.created_at)}</div>${m.body}`);
        log.appendChild(div); log.scrollTop = log.scrollHeight;
      }
    });
    ctx.on('support', async () => { sessions = await api.get('/support/sessions', { status: ctx.query.status || 'active' }); drawQueue(); });
  },
};
