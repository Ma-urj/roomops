// Workflow automation: library, run history, templates.
import { api } from '../api.js';
import { html, raw, icon, fmt, pageHeader, tabs, runBadge, empty, toast, modal, mountTable } from '../ui.js';
import { runLog } from './_shared.js';

const CAT = { 'self-healing': ['Self-healing', 'zap'], automation: ['Automation', 'play'], energy: ['Energy', 'leaf'], support: ['Support', 'headset'], maintenance: ['Maintenance', 'wrench'] };

export function triggerText(t = {}) {
  switch (t.type) {
    case 'schedule': return `Schedule: ${t.description || t.cron}`;
    case 'alert': return `Alert raised${t.severity?.length ? ` (${t.severity.join(', ')})` : ''}${t.category ? ` on ${t.category}` : ''}${t.rule_id ? ' · specific rule' : ''}`;
    case 'device_status': return `Device becomes ${t.to || 'any'}${t.category ? ` (${t.category})` : ''}`;
    case 'booking_start': return `${Math.abs(t.offset_min || 0)} min ${Number(t.offset_min) < 0 ? 'before' : 'after'} a meeting starts`;
    case 'booking_end': return `${Math.abs(t.offset_min || 0)} min after a meeting ends`;
    case 'occupancy_vacant': return `Room vacant ${t.after_min || 15} min with equipment on`;
    case 'readiness_failed': return 'Readiness test fails';
    case 'help_request': return 'Help pressed on a room panel';
    case 'webhook': return 'Inbound webhook';
    default: return 'Manual';
  }
}

export default {
  async render(el, ctx) {
    const tab = ctx.query.tab || 'workflows';
    el.innerHTML = String(html`${pageHeader('Workflow automation', 'Self-healing, scheduling and room automation that runs 24/7', ctx.can('manager') ? html`<a class="btn primary" href="#/automation/new">${icon('plus', 'sm')}New workflow</a>` : '')}
      ${tabs([{ key: 'workflows', label: 'Workflows', icon: 'zap' }, { key: 'runs', label: 'Run history', icon: 'history' }, { key: 'templates', label: 'Templates', icon: 'book' }], tab)}<div id="body"></div>`);
    const body = el.querySelector('#body');
    if (tab === 'runs') return runs(body, ctx);
    if (tab === 'templates') return templates(body, ctx);
    return library(body, ctx);
  },
};

async function library(body, ctx) {
  const wfs = await api.get('/workflows');
  const groups = {};
  for (const w of wfs) (groups[w.category] ||= []).push(w);
  const totalRuns = wfs.reduce((a, w) => a + w.runs_7d, 0);
  body.innerHTML = String(html`
    <div class="kpis">
      <div class="kpi card"><div class="kpi-label">Active workflows</div><div class="kpi-value">${wfs.filter((w) => w.enabled).length}<small>/ ${wfs.length}</small></div></div>
      <div class="kpi card"><div class="kpi-label">Runs · 7 days</div><div class="kpi-value">${fmt.num(totalRuns)}</div></div>
      <div class="kpi card"><div class="kpi-label">Success rate · 7 days</div><div class="kpi-value">${totalRuns ? fmt.pct((wfs.reduce((a, w) => a + w.success_7d, 0) / totalRuns) * 100) : '—'}</div></div>
      <div class="kpi card"><div class="kpi-label">Self-healing workflows</div><div class="kpi-value">${(groups['self-healing'] || []).filter((w) => w.enabled).length}</div></div>
    </div>
    ${Object.entries(groups).map(([cat, list]) => html`<div class="section-title" style="margin-top:8px">${CAT[cat]?.[0] || fmt.label(cat)}</div>
      <div class="grid g-auto" style="grid-template-columns:repeat(auto-fill,minmax(340px,1fr));margin-bottom:16px">${list.map((w) => html`<div class="card" style="display:flex;flex-direction:column">
        <div class="card-head"><h3 style="min-width:0">${icon(CAT[w.category]?.[1] || 'zap', 'sm')}<a href="#/automation/${w.id}">${w.name}</a></h3>
          <label class="switch" title="${w.enabled ? 'Enabled' : 'Disabled'}"><input type="checkbox" data-toggle="${w.id}" ${w.enabled ? raw('checked') : ''} ${ctx.can('manager') && (!ctx.me.user.org_id || w.org_id) ? '' : raw('disabled')}><span class="slider"></span></label></div>
        <div class="body" style="flex:1;display:flex;flex-direction:column;gap:10px">
          <div class="small sec">${w.description}</div>
          <div class="small"><span class="chip">${icon('play', 'xs')}${triggerText(w.trigger)}</span> <span class="chip">${w.steps.length} steps</span> ${w.org_name ? html`<span class="chip">${w.org_name}</span>` : html`<span class="chip">All customers</span>`}</div>
          <div class="row between small" style="margin-top:auto"><span class="muted">${w.last_run_at ? `Last run ${fmt.ago(w.last_run_at)}` : 'Never run'} · ${w.runs_7d} runs / 7d</span>${w.last_status ? runBadge(w.last_status) : ''}</div>
          <div class="row">${ctx.can('technician') ? html`<button class="btn sm" data-run="${w.id}">${icon('play', 'sm')}Run now</button>` : ''}<a class="btn sm ghost" href="#/automation/${w.id}">${ctx.can('manager') ? 'Edit' : 'View'}</a></div>
        </div></div>`)}</div>`)}
    ${!wfs.length ? empty('No workflows yet. Start from a template.', 'zap') : ''}`);
  body.addEventListener('change', async (e) => {
    const id = e.target.dataset.toggle; if (!id) return;
    await api.put(`/workflows/${id}`, { enabled: e.target.checked });
    toast(`Workflow ${e.target.checked ? 'enabled' : 'disabled'}`, 'success');
  });
  body.addEventListener('click', async (e) => {
    const id = e.target.closest('[data-run]')?.dataset.run;
    if (!id) return;
    const w = wfs.find((x) => x.id === Number(id));
    let payload = {};
    if (['booking_start', 'booking_end', 'occupancy_vacant', 'help_request', 'readiness_failed'].includes(w.trigger.type) || w.steps.some((s) => (s.target || '').startsWith('trigger_'))) {
      const rooms = await api.get('/rooms');
      const pick = await new Promise((resolve) => {
        const m = modal({ title: `Run "${w.name}"`, body: html`<p class="small sec">This workflow acts on a triggering room/device. Choose a room to run it against.</p><select id="run-room" style="width:100%">${rooms.map((r) => html`<option value="${r.id}">${r.name} — ${r.site_name}</option>`)}</select>`,
          actions: [{ label: 'Cancel', kind: 'ghost', value: null }, { label: 'Run', onClick: (el2) => ({ room_id: Number(el2.querySelector('#run-room').value) }) }] });
        m.done.then(resolve);
      });
      if (!pick) return;
      payload = pick;
    }
    const r = await api.post(`/workflows/${id}/run`, payload);
    toast('Workflow started', 'success');
    showRun(r.run_id, ctx);
  });
}

export async function showRun(runId, ctx) {
  const m = modal({ title: 'Workflow run', wide: true, body: html`<div id="run-view"><span class="spin"></span></div>` });
  const draw = async () => {
    const box = m.el.querySelector('#run-view');
    if (!box) return;
    const r = await api.get(`/workflow-runs/${runId}`);
    box.innerHTML = String(html`<div class="row between" style="margin-bottom:12px"><div><strong>${r.workflow_name}</strong><div class="small muted">Started ${fmt.datetime(r.started_at)}${r.finished_at ? ` · ${fmt.dur(r.finished_at - r.started_at)}` : ''}</div></div>${runBadge(r.status)}</div>${runLog(r.log)}`);
    return r.status;
  };
  const off = ctx.on('workflow_run', (x) => { if (x.id === runId) draw(); });
  await draw();
  m.done.then(off);
}

async function runs(body, ctx) {
  let rows = await api.get('/workflow-runs', { limit: 300 });
  body.innerHTML = '<div class="card" id="tbl"></div>';
  const table = mountTable(body.querySelector('#tbl'), {
    rows, pageSize: 50,
    columns: [
      { key: 'started_at', label: 'Started', render: (r) => html`<span class="nowrap">${fmt.datetime(r.started_at)}</span>` },
      { key: 'workflow_name', label: 'Workflow', render: (r) => html`<a class="link" href="#/automation/${r.workflow_id}">${r.workflow_name}</a><div class="cell-sub">${fmt.label(r.category)}</div>` },
      { key: 'trigger', label: 'Trigger', sort: (r) => r.trigger_info?.type, render: (r) => html`${fmt.label(r.trigger_info?.type)}<div class="cell-sub">${r.trigger_info?.device_name || r.trigger_info?.room_name || r.trigger_info?.actor || ''}</div>` },
      { key: 'steps', label: 'Steps', align: 'right', sort: (r) => r.log?.length, render: (r) => Math.max(0, (r.log?.length || 1) - 1) },
      { key: 'dur', label: 'Duration', sort: (r) => (r.finished_at || Date.now()) - r.started_at, render: (r) => (r.finished_at ? fmt.dur(r.finished_at - r.started_at) : '…') },
      { key: 'status', label: 'Result', render: (r) => runBadge(r.status) },
      { key: '_v', label: '', sortable: false, align: 'right', render: (r) => html`<button class="btn xs ghost" data-view="${r.id}">Details</button>` },
    ],
  });
  body.addEventListener('click', (e) => { const id = e.target.closest('[data-view]')?.dataset.view; if (id) showRun(Number(id), ctx); });
  ctx.on('workflow_run', async (x) => { if (x.finished_at || x.started_at) { rows = await api.get('/workflow-runs', { limit: 300 }); table.setRows(rows); } });
}

async function templates(body, ctx) {
  const meta = await api.get('/workflows/meta');
  body.innerHTML = String(html`<p class="sec" style="margin-bottom:14px">Proven automations you can install in one click and tailor afterwards.</p>
    <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(320px,1fr))">${meta.templates.map((t) => html`<div class="card"><div class="card-head"><h3>${icon(CAT[t.category]?.[1] || 'zap', 'sm')}${t.name}</h3><span class="cat-pill">${CAT[t.category]?.[0] || t.category}</span></div>
      <div class="body"><p class="small sec">${t.description}</p><div class="small" style="margin:8px 0"><span class="chip">${triggerText(t.trigger)}</span> <span class="chip">${t.steps.length} steps</span></div>
      ${ctx.can('manager') ? html`<button class="btn sm primary" data-tpl="${t.key}">${icon('plus', 'sm')}Use template</button>` : ''}</div></div>`)}</div>`);
  body.addEventListener('click', async (e) => {
    const key = e.target.closest('[data-tpl]')?.dataset.tpl;
    if (!key) return;
    const t = meta.templates.find((x) => x.key === key);
    const w = await api.post('/workflows', { name: t.name, description: t.description, category: t.category, trigger: t.trigger, steps: t.steps, enabled: false });
    toast('Template installed (disabled) — review and enable it', 'success');
    location.hash = `#/automation/${w.id}`;
  });
}
