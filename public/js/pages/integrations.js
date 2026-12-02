// Integrations: ITSM, notifications, calendars, UC platforms, identity — plus delivery log.
import { api } from '../api.js';
import { html, raw, icon, fmt, pageHeader, tabs, empty, toast, formModal, confirmDlg, mountTable } from '../ui.js';

const GROUP_ICON = { 'ITSM / Ticketing': 'ticket', Notifications: 'bell', 'Calendars & Rooms': 'calendar', 'UC Platforms': 'video', Identity: 'key' };

export default {
  async render(el, ctx) {
    const tab = ctx.query.tab || 'connectors';
    el.innerHTML = String(html`${pageHeader('Integrations', 'Connect ticketing, messaging, calendars, conferencing platforms and identity providers')}
      ${tabs([{ key: 'connectors', label: 'Connectors', icon: 'link' }, ...(ctx.can('manager') ? [{ key: 'log', label: 'Delivery log', icon: 'history' }, { key: 'api', label: 'REST API & webhooks', icon: 'key' }] : [])], tab)}<div id="body"></div>`);
    const body = el.querySelector('#body');
    if (tab === 'log') return log(body);
    if (tab === 'api') return apiDocs(body);
    return connectors(body, ctx);
  },
};

async function connectors(body, ctx) {
  const [types, rows] = await Promise.all([api.get('/integrations/types'), api.get('/integrations')]);
  const groups = {};
  for (const [key, t] of Object.entries(types)) (groups[t.group] ||= []).push({ key, ...t, configured: rows.filter((r) => r.type === key) });
  body.innerHTML = String(html`${Object.entries(groups).map(([g, list]) => html`<div class="section-title" style="margin-top:6px">${g}</div>
    <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(300px,1fr));margin-bottom:16px">${list.map((t) => html`<div class="card"><div class="card-head"><h3>${icon(GROUP_ICON[g] || 'link', 'sm')}${t.label}</h3>
      ${t.configured.length ? html`<span class="badge ${t.configured.some((c) => c.enabled) ? 'tone-good' : 'tone-neutral'} subtle">${t.configured.some((c) => c.enabled) ? 'Connected' : 'Disabled'}</span>` : html`<span class="badge tone-neutral subtle">Not connected</span>`}</div>
      <div class="body">${t.configured.map((c) => html`<div class="row between" style="padding:6px 0;border-top:1px solid var(--border)"><div style="min-width:0"><div style="font-weight:600">${c.name}</div><div class="small muted">${c.config?.mode === 'simulate' ? 'Demo mode · ' : ''}${c.last_status ? `last: ${c.last_status} ${fmt.ago(c.last_used_at)}` : 'never used'}</div></div>
        ${ctx.can('admin') ? html`<div class="row"><label class="switch"><input type="checkbox" data-toggle="${c.id}" ${c.enabled ? raw('checked') : ''}><span class="slider"></span></label><button class="btn xs ghost" data-edit="${c.id}">${icon('settings', 'xs')}</button></div>` : ''}</div>`)}
        <div class="row" style="margin-top:8px">${ctx.can('admin') ? html`<button class="btn sm" data-add="${t.key}">${icon('plus', 'sm')}${t.configured.length ? 'Add another' : 'Connect'}</button>` : ''}${t.configured.length && ctx.can('manager') ? html`<button class="btn sm ghost" data-test="${t.configured[0].id}">Test</button>` : ''}</div></div></div>`)}</div>`)}`);
  const form = (type, existing) => {
    const def = types[type];
    return formModal({
      title: `${existing ? 'Configure' : 'Connect'} ${def.label}`, wide: true,
      intro: 'Secrets are stored server-side and never shown again. Demo mode records messages in the delivery log instead of sending them.',
      fields: [{ name: 'name', label: 'Display name', required: true }, { name: 'mode', label: 'Mode', type: 'select', options: [{ value: 'live', label: 'Live' }, { value: 'simulate', label: 'Demo (simulate)' }] },
        ...def.fields.map((f) => ({ name: f, label: fmt.label(f), type: /password|secret|token|key|certificate|json/.test(f) ? 'password' : 'text', autocomplete: 'new-password' })),
        { name: 'enabled', label: 'Status', type: 'checkbox', checkLabel: 'Enabled' }],
      values: existing ? { name: existing.name, enabled: !!existing.enabled, mode: existing.config?.mode || 'live', ...existing.config } : { name: def.label, enabled: true, mode: 'live' },
      onSubmit: async (v) => {
        const { name, enabled, ...config } = v;
        if (config.mode === 'live') delete config.mode;
        if (existing) await api.put(`/integrations/${existing.id}`, { name, enabled, config: { ...config, mode: v.mode === 'simulate' ? 'simulate' : null } });
        else await api.post('/integrations', { type, name, enabled, config });
        toast('Integration saved', 'success'); ctx.refresh();
      },
    });
  };
  body.addEventListener('click', async (e) => {
    const add = e.target.closest('[data-add]')?.dataset.add; if (add) return form(add);
    const edit = e.target.closest('[data-edit]')?.dataset.edit;
    if (edit) { const c = rows.find((r) => r.id === Number(edit)); return form(c.type, c); }
    const test = e.target.closest('[data-test]')?.dataset.test;
    if (test) { const r = await api.post(`/integrations/${test}/test`); toast(r.message, r.ok ? 'success' : 'error', 6000); }
  });
  body.addEventListener('change', async (e) => {
    const id = e.target.dataset.toggle; if (!id) return;
    await api.put(`/integrations/${id}`, { enabled: e.target.checked }); toast(`Integration ${e.target.checked ? 'enabled' : 'disabled'}`, 'success');
  });
  void confirmDlg; void empty;
}

async function log(body) {
  const rows = await api.get('/outbox');
  body.innerHTML = '<div class="card" id="tbl"></div>';
  mountTable(body.querySelector('#tbl'), {
    rows, empty: 'No outbound messages yet',
    columns: [
      { key: 'created_at', label: 'Time', render: (r) => fmt.datetime(r.created_at) }, { key: 'channel', label: 'Channel', render: (r) => html`<span class="chip">${r.channel}</span>` },
      { key: 'subject', label: 'Message', render: (r) => html`<div class="cell-main">${r.subject || '—'}</div><div class="cell-sub">${(r.body || '').slice(0, 120)}</div>` }, { key: 'target', label: 'Target', render: (r) => html`<span class="small">${r.target || '—'}</span>` },
      { key: 'status', label: 'Result', render: (r) => html`<span class="badge ${{ sent: 'tone-good', simulated: 'tone-info', ok: 'tone-good', failed: 'tone-critical', skipped: 'tone-neutral' }[r.status] || 'tone-neutral'} subtle">${r.status}</span><div class="cell-sub">${r.response || ''}</div>` },
    ],
  });
}

function apiDocs(body) {
  const base = location.origin;
  const eps = [['GET', '/api/rooms', 'List rooms with live health'], ['GET', '/api/rooms/{id}', 'Room detail: devices, bookings, alerts, readiness'], ['POST', '/api/rooms/{id}/power', 'Room on/off — body {"state":"on"|"off"}'],
    ['POST', '/api/rooms/{id}/readiness', 'Run a readiness test'], ['GET', '/api/devices', 'Device inventory (filters: category, status, site_id, q)'], ['POST', '/api/devices/{id}/command', 'Send a command — body {"command":"power_on","params":{}}'],
    ['GET', '/api/devices/{id}/metrics?hours=24', 'Telemetry history'], ['GET', '/api/alerts?status=active', 'Alerts'], ['POST', '/api/alerts/{id}/acknowledge', 'Acknowledge an alert'], ['POST', '/api/tickets', 'Create a ticket'],
    ['GET', '/api/analytics/utilization?days=30', 'Space utilization analytics'], ['GET', '/api/analytics/energy?days=30', 'Energy analytics'], ['GET', '/api/export/{devices|rooms|alerts|tickets|energy|utilization}', 'CSV exports'],
    ['POST', '/api/hooks/workflows/{id}/{token}', 'Inbound webhook — triggers a workflow (no API key needed)'], ['GET', '/api/stream', 'Server-Sent Events: devices, alert, ticket, readiness, workflow_run…']];
  body.innerHTML = String(html`<div class="grid g2"><div class="card"><div class="card-head"><h3>${icon('key', 'sm')}Authentication</h3></div><div class="body">
      <p class="sec">Create an API key under <a class="link" href="#/admin?tab=apikeys">Administration → API keys</a>, then send it as a bearer token. Keys inherit the creating user's role and organization scope. MSP users can scope requests with the <code>X-Org-Id</code> header.</p>
      <pre class="code">curl -H "Authorization: Bearer rk_…" \\
     -H "X-Org-Id: 1" \\
     ${base}/api/rooms</pre></div></div>
    <div class="card"><div class="card-head"><h3>${icon('send', 'sm')}Outbound webhooks</h3></div><div class="body"><p class="sec">The <strong>Generic Webhook</strong> connector POSTs JSON for every notification. When a secret is set, each request carries <code>X-RoomOps-Signature: sha256=&lt;HMAC of body&gt;</code> so you can verify authenticity.</p>
      <pre class="code">{ "event": "notification", "subject": "[CRITICAL] Device offline — Rainier Display L",
  "body": "…", "severity": "critical", "link": "#/alerts/123", "org_id": 1 }</pre></div></div>
    <div class="card span-all"><div class="card-head"><h3>Endpoints</h3></div><div class="table-wrap"><table class="table"><thead><tr><th>Method</th><th>Path</th><th>Description</th></tr></thead><tbody>
      ${eps.map(([m, p, d]) => html`<tr><td><span class="badge tone-${m === 'GET' ? 'info' : 'accent'} subtle">${m}</span></td><td class="mono">${p}</td><td>${d}</td></tr>`)}</tbody></table></div></div></div>`);
}
