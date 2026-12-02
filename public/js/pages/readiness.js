// Automated room readiness: estate status, test profiles, history.
import { api } from '../api.js';
import { html, raw, icon, fmt, pageHeader, tabs, readyBadge, empty, toast, formModal, confirmDlg, mountTable, kpi, ROOM_TYPES, catIcon, modal } from '../ui.js';
import { chart, hbars } from '../charts.js';

export default {
  async render(el, ctx) {
    const tab = ctx.query.tab || 'status';
    el.innerHTML = String(html`${pageHeader('Room readiness', 'Automated end-to-end tests catch problems before meetings — not during them', ctx.can('technician') ? html`<button class="btn primary" data-act="run-all">${icon('play', 'sm')}Test all rooms now</button>` : '')}
      ${tabs([{ key: 'status', label: 'Status', icon: 'shield' }, { key: 'profiles', label: 'Test profiles', icon: 'clock' }, { key: 'history', label: 'History', icon: 'history' }], tab)}<div id="body"></div>`);
    el.querySelector('[data-act="run-all"]')?.addEventListener('click', async (e) => {
      e.target.disabled = true;
      try { const r = await api.post('/readiness/run', {}); toast(`Tested ${r.tested} rooms: ${r.ready} ready, ${r.degraded} degraded, ${r.not_ready} not ready`, r.not_ready ? 'warning' : 'success', 6000); ctx.refresh(); }
      catch (ex) { toast(ex.message, 'error'); } finally { e.target.disabled = false; }
    });
    const body = el.querySelector('#body');
    if (tab === 'profiles') return profiles(body, ctx);
    if (tab === 'history') return history(body, ctx);
    return status(body, ctx);
  },
};

async function status(body, ctx) {
  const s = await api.get('/readiness/summary');
  const total = s.rooms.length || 1;
  body.innerHTML = String(html`
    <div class="kpis">
      ${kpi({ label: 'Ready', value: s.counts.ready, tone: 'good', sub: fmt.pct((s.counts.ready / total) * 100) + ' of rooms', ic: 'check-circle' })}
      ${kpi({ label: 'Degraded', value: s.counts.degraded, tone: s.counts.degraded ? 'warning' : undefined, sub: 'Non-critical checks failing', ic: 'triangle' })}
      ${kpi({ label: 'Not ready', value: s.counts.not_ready, tone: s.counts.not_ready ? 'critical' : undefined, sub: 'Critical checks failing', ic: 'octagon' })}
      ${kpi({ label: 'Untested', value: s.counts.untested, sub: 'No result yet', ic: 'clock' })}
    </div>
    <div class="grid g2" style="margin-bottom:14px">
      <div class="card"><div class="card-head"><h3>Daily pass rate · 14 days</h3></div><div class="body">${chart('bars', { height: 200, labels: s.trend.map((t) => t.day), xFormat: fmt.dateShort,
        series: [{ name: 'Ready', values: s.trend.map((t) => t.ready), color: 'var(--good)' }, { name: 'Degraded', values: s.trend.map((t) => t.degraded), color: 'var(--warning)' }, { name: 'Not ready', values: s.trend.map((t) => t.not_ready), color: 'var(--critical)' }] })}</div></div>
      <div class="card"><div class="card-head"><h3>Most frequent failures · 7 days</h3></div><div class="body">${hbars(s.top_failures.map((f) => ({ label: f.name, value: f.n })), { color: 'var(--s2)', format: (v) => `${v}×`, empty: 'No failures in the last 7 days' })}</div></div>
    </div>
    <div class="card" id="tbl"></div>`);
  mountTable(body.querySelector('#tbl'), {
    rows: s.rooms, rowHref: (r) => `#/rooms/${r.id}?tab=readiness`, pageSize: 60,
    columns: [
      { key: 'name', label: 'Room', render: (r) => html`<div class="cell-main">${r.name}</div><div class="cell-sub">${r.site_name} · ${r.building_name}</div>` },
      { key: 'type', label: 'Type', render: (r) => fmt.label(r.type) },
      { key: 'readiness_status', label: 'Status', render: (r) => readyBadge(r.readiness_status, r.readiness_score), sort: (r) => ({ not_ready: 0, degraded: 1, ready: 2 }[r.readiness_status] ?? 3) },
      { key: 'readiness_at', label: 'Last tested', render: (r) => (r.readiness_at ? fmt.ago(r.readiness_at) : '—') },
      { key: 'next_booking_at', label: 'Next meeting', render: (r) => (r.next_booking_at ? html`${fmt.until(r.next_booking_at)}${r.readiness_status === 'not_ready' ? html` <span class="badge tone-critical subtle">at risk</span>` : ''}` : '—') },
      ...(ctx.can('technician') ? [{ key: '_r', label: '', sortable: false, align: 'right', render: (r) => html`<button class="btn xs" data-test="${r.id}">${icon('play', 'xs')}Test</button>` }] : []),
    ],
  });
  body.addEventListener('click', async (e) => {
    const id = e.target.closest('[data-test]')?.dataset.test;
    if (!id) return;
    e.target.closest('button').disabled = true;
    const r = await api.post(`/rooms/${id}/readiness`);
    showResult(r);
    status(body, ctx);
  });
}

export function showResult(r) {
  modal({ title: `${r.room_name} — readiness ${r.score}%`, wide: true, body: html`<div class="row" style="margin-bottom:12px">${readyBadge(r.status, r.score)}<span class="small muted">${fmt.dur(r.duration_ms)} · ${r.checks.reduce((a, d) => a + d.checks.length, 0)} checks</span></div>
    ${r.checks.map((d) => html`<div style="margin-bottom:10px"><div class="row">${catIcon(d.category, 'sm')}<strong>${d.device_name}</strong></div>${d.checks.map((c) => html`<div class="check-row"><span class="${c.pass ? 'ok' : 'bad'}">${icon(c.pass ? 'check-circle' : 'octagon', 'sm')}</span><span style="flex:1">${c.name}${c.critical ? html` <span class="chip">critical</span>` : ''}<div class="small muted">${c.detail}</div></span></div>`)}</div>`)}` });
}

async function profiles(body, ctx) {
  const [rows, meta, sites] = await Promise.all([api.get('/readiness/profiles'), api.get('/readiness/meta'), api.get('/sites')]);
  body.innerHTML = String(html`<div class="toolbar"><span class="muted">Profiles decide when tests run and which checks they include.</span><span class="grow"></span>${ctx.can('manager') ? html`<button class="btn primary" data-new>${icon('plus', 'sm')}New profile</button>` : ''}</div>
    <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(340px,1fr))">${rows.map((p) => html`<div class="card"><div class="card-head"><h3>${icon('shield', 'sm')}${p.name}</h3><span class="badge ${p.enabled ? 'tone-good' : 'tone-neutral'} subtle">${p.enabled ? 'Enabled' : 'Disabled'}</span></div>
      <div class="body"><p class="small sec">${p.description}</p>
        <div class="small" style="margin:8px 0;display:flex;gap:6px;flex-wrap:wrap">${p.schedule ? html`<span class="chip">${icon('clock', 'xs')}${p.schedule_text}</span>` : ''}${p.before_meeting_min ? html`<span class="chip">${icon('calendar', 'xs')}${p.before_meeting_min} min before meetings</span>` : ''}
          ${p.scope?.room_types?.length ? html`<span class="chip">${p.scope.room_types.join(', ')}</span>` : html`<span class="chip">All rooms</span>`}${(p.checks || []).map((c) => html`<span class="chip">${c}</span>`)}</div>
        <div class="row">${ctx.can('technician') ? html`<button class="btn sm" data-run="${p.id}">${icon('play', 'sm')}Run now</button>` : ''}${ctx.can('manager') ? html`<button class="btn sm ghost" data-edit="${p.id}">Edit</button><button class="btn sm ghost" data-del="${p.id}">${icon('trash', 'sm')}</button>` : ''}
        <span class="grow"></span><span class="small muted">${p.last_run_at ? `Last ran ${fmt.ago(p.last_run_at)}` : ''}</span></div></div></div>`)}</div>`);
  const form = (p) => formModal({
    title: p ? 'Edit test profile' : 'New test profile', wide: true,
    fields: [{ name: 'name', label: 'Name', required: true, full: true }, { name: 'description', label: 'Description', full: true },
      { name: 'schedule', label: 'Schedule (cron)', placeholder: '0 7 * * 1-5', help: 'Leave blank for pre-meeting only.' }, { name: 'before_meeting_min', label: 'Run before each meeting (minutes)', type: 'number', min: 0 },
      { name: 'site_id', label: 'Limit to site', type: 'select', placeholder: 'All sites', options: sites.map((s) => ({ value: s.id, label: s.name })) },
      { name: 'room_types', label: 'Room types', type: 'multiselect', options: ROOM_TYPES, full: true },
      { name: 'checks', label: 'Checks', type: 'multiselect', options: meta.groups.map((g) => ({ value: g.key, label: g.label })), full: true },
      { name: 'enabled', label: 'Status', type: 'checkbox', checkLabel: 'Enabled' }],
    values: p ? { ...p, site_id: p.scope?.site_id, room_types: p.scope?.room_types || [], enabled: !!p.enabled } : { checks: meta.groups.map((g) => g.key), enabled: true },
    onSubmit: async (v) => {
      const payload = { name: v.name, description: v.description, schedule: v.schedule, before_meeting_min: v.before_meeting_min, checks: v.checks, enabled: v.enabled, scope: { site_id: v.site_id ? Number(v.site_id) : undefined, room_types: v.room_types } };
      if (p) await api.put(`/readiness/profiles/${p.id}`, payload); else await api.post('/readiness/profiles', payload);
      toast('Profile saved', 'success'); ctx.refresh();
    },
  });
  body.addEventListener('click', async (e) => {
    if (e.target.closest('[data-new]')) return form(null);
    const edit = e.target.closest('[data-edit]')?.dataset.edit; if (edit) return form(rows.find((p) => p.id === Number(edit)));
    const del = e.target.closest('[data-del]')?.dataset.del;
    if (del && (await confirmDlg('Delete this profile?', { danger: true, confirm: 'Delete' }))) { await api.del(`/readiness/profiles/${del}`); ctx.refresh(); }
    const run = e.target.closest('[data-run]')?.dataset.run;
    if (run) {
      const p = rows.find((x) => x.id === Number(run));
      const r = await api.post('/readiness/run', { profile_id: p.id, site_id: p.scope?.site_id, room_types: p.scope?.room_types });
      toast(`Tested ${r.tested} rooms: ${r.ready} ready, ${r.degraded} degraded, ${r.not_ready} not ready`, r.not_ready ? 'warning' : 'success', 6000);
    }
  });
}

async function history(body) {
  const rows = await api.get('/readiness/results', { limit: 400 });
  body.innerHTML = '<div class="card" id="tbl"></div>';
  mountTable(body.querySelector('#tbl'), {
    rows, pageSize: 50,
    columns: [
      { key: 'run_at', label: 'Run', render: (r) => fmt.datetime(r.run_at) },
      { key: 'room_name', label: 'Room', render: (r) => html`<a class="link" href="#/rooms/${r.room_id}?tab=readiness">${r.room_name}</a>` },
      { key: 'trigger', label: 'Trigger', render: (r) => fmt.label(r.trigger) },
      { key: 'status', label: 'Result', render: (r) => readyBadge(r.status, r.score), sort: (r) => r.score },
      { key: 'duration_ms', label: 'Duration', align: 'right', render: (r) => fmt.dur(r.duration_ms) },
      { key: '_v', label: '', sortable: false, align: 'right', render: (r) => html`<button class="btn xs ghost" data-view="${r.id}">Details</button>` },
    ],
  });
  body.addEventListener('click', async (e) => {
    const id = e.target.closest('[data-view]')?.dataset.view;
    if (!id) return;
    const r = await api.get(`/readiness/results/${id}`);
    if (!r.checks?.length) { toast('Detailed check data is not retained for this historical result', 'info'); return; }
    showResult(r);
  });
  void raw; void empty;
}
