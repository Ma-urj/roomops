// Firmware compliance and rollout jobs; configuration drift overview.
import { api } from '../api.js';
import { html, raw, icon, fmt, pageHeader, tabs, kpi, empty, toast, formModal, confirmDlg, CAT_LABEL, mountTable } from '../ui.js';
import { segbar } from '../charts.js';

export default {
  async render(el, ctx) {
    const tab = ctx.query.tab || 'compliance';
    el.innerHTML = String(html`${pageHeader('Firmware & configuration', 'Keep every device on certified firmware and its approved configuration')}
      ${tabs([{ key: 'compliance', label: 'Firmware compliance', icon: 'chip' }, { key: 'jobs', label: 'Rollouts', icon: 'upload' }, { key: 'drift', label: 'Configuration drift', icon: 'git' }], tab)}<div id="body"></div>`);
    const body = el.querySelector('#body');
    if (tab === 'jobs') return jobs(body, ctx);
    if (tab === 'drift') return drift(body, ctx);
    return compliance(body, ctx);
  },
};

async function compliance(body, ctx) {
  const rows = await api.get('/firmware/compliance');
  const total = rows.reduce((a, r) => a + r.total, 0);
  const current = rows.reduce((a, r) => a + r.current, 0);
  body.innerHTML = String(html`
    <div class="kpis">${kpi({ label: 'Fleet compliance', value: fmt.pct((current / Math.max(1, total)) * 100), sub: `${current} of ${total} devices on latest`, ic: 'shield', tone: current === total ? 'good' : undefined })}
      ${kpi({ label: 'Updates available', value: total - current, ic: 'download' })}${kpi({ label: 'Models tracked', value: rows.length, ic: 'book' })}</div>
    <div class="card" id="tbl"></div>`);
  mountTable(body.querySelector('#tbl'), {
    rows, initialSort: { key: 'outdated', dir: -1 },
    columns: [
      { key: 'model', label: 'Model', render: (r) => html`<div class="cell-main"><a class="link" href="#/drivers/${r.driver_id}">${r.manufacturer} ${r.model}</a></div><div class="cell-sub">${CAT_LABEL[r.category]}</div>` },
      { key: 'firmware_latest', label: 'Latest certified', render: (r) => html`<span class="mono">${r.firmware_latest}</span>` },
      { key: 'versions', label: 'Versions in field', sortable: false, render: (r) => html`<div style="min-width:160px">${segbar(r.versions.map((v) => ({ label: v.version, value: v.count, color: v.version === r.firmware_latest ? 'var(--good)' : 'var(--s2)' })))}<div class="cell-sub">${r.versions.map((v) => `${v.version} ×${v.count}`).join(' · ')}</div></div>` },
      { key: 'total', label: 'Devices', align: 'right' }, { key: 'outdated', label: 'Outdated', align: 'right', render: (r) => (r.outdated ? html`<strong class="tone-text-warning">${r.outdated}</strong>` : '0') },
      { key: 'compliance', label: 'Compliance', align: 'right', render: (r) => `${r.compliance}%` },
      ...(ctx.can('manager') ? [{ key: '_a', label: '', sortable: false, align: 'right', render: (r) => (r.outdated ? html`<button class="btn xs primary" data-roll="${r.driver_id}">${icon('upload', 'xs')}Roll out</button>` : html`<span class="badge tone-good subtle">${icon('check', 'xs')}Current</span>`) }] : []),
    ],
  });
  body.addEventListener('click', async (e) => {
    const id = e.target.closest('[data-roll]')?.dataset.roll;
    if (!id) return;
    const r = rows.find((x) => x.driver_id === Number(id));
    const pad = (n) => String(n).padStart(2, '0');
    const tonight = new Date(); tonight.setHours(22, 0, 0, 0);
    await formModal({
      title: `Roll out firmware — ${r.manufacturer} ${r.model}`,
      intro: `${r.outdated} device(s) are not on ${r.firmware_latest}. Devices update three at a time, reboot, and roll back automatically if verification fails.`,
      fields: [{ name: 'version', label: 'Target version', type: 'select', options: r.firmware_versions.slice().reverse() },
        { name: 'when', label: 'When', type: 'select', options: [{ value: 'now', label: 'Start now' }, { value: 'tonight', label: 'Tonight at 22:00' }, { value: 'custom', label: 'Custom time' }] },
        { name: 'at', label: 'Custom start', type: 'datetime-local', showIf: 'when=custom' }],
      values: { version: r.firmware_latest, when: 'now', at: `${tonight.getFullYear()}-${pad(tonight.getMonth() + 1)}-${pad(tonight.getDate())}T22:00` },
      submitLabel: 'Schedule rollout',
      onSubmit: async (v) => {
        const scheduled_at = v.when === 'now' ? null : v.when === 'tonight' ? tonight.getTime() : new Date(v.at).getTime();
        const j = await api.post('/firmware/jobs', { driver_id: r.driver_id, version: v.version, scheduled_at });
        toast(`Rollout scheduled for ${j.devices} device(s)`, 'success');
        location.hash = '#/firmware?tab=jobs';
      },
    });
  });
}

async function jobs(body, ctx) {
  const draw = async () => {
    const rows = await api.get('/firmware/jobs');
    body.innerHTML = String(html`<div class="stack">${rows.length ? rows.map((j) => html`<div class="card"><div class="card-head"><h3>${icon('chip', 'sm')}${j.manufacturer} ${j.model} → <span class="mono">${j.target_version}</span></h3>
      <div class="row"><span class="badge ${{ completed: 'tone-good', running: 'tone-info', scheduled: 'tone-neutral', failed: 'tone-critical', cancelled: 'tone-neutral', completed_with_errors: 'tone-warning' }[j.status]} subtle">${fmt.label(j.status)}</span>
      ${['scheduled', 'running'].includes(j.status) && ctx.can('manager') ? html`<button class="btn xs ghost" data-cancel="${j.id}">Cancel</button>` : ''}</div></div>
      <div class="body"><div class="row" style="margin-bottom:8px"><div class="meter tone-${j.status === 'failed' ? 'critical' : j.status.startsWith('completed') ? 'good' : 'accent'}" style="flex:1"><span style="width:${j.progress}%"></span></div><strong class="num">${j.progress}%</strong></div>
        <div class="small muted">${j.device_ids.length || '—'} devices · created by ${j.created_by} ${fmt.ago(j.created_at)} · ${j.status === 'scheduled' ? `starts ${fmt.datetime(j.scheduled_at)}` : j.finished_at ? `finished ${fmt.datetime(j.finished_at)}` : j.started_at ? `started ${fmt.ago(j.started_at)}` : ''}</div>
        ${j.log?.length ? html`<details style="margin-top:8px"><summary class="small">Log (${j.log.length})</summary><pre class="code" style="margin-top:6px">${j.log.map((l) => `${new Date(l.ts).toLocaleTimeString()}  ${l.level.toUpperCase().padEnd(5)} ${l.msg}`).join('\n')}</pre></details>` : ''}</div></div>`) : empty('No firmware rollouts yet', 'chip')}</div>`);
  };
  await draw();
  body.addEventListener('click', async (e) => {
    const id = e.target.closest('[data-cancel]')?.dataset.cancel;
    if (id && (await confirmDlg('Cancel this rollout? Devices already updated keep the new firmware.', { confirm: 'Cancel rollout', danger: true }))) { await api.post(`/firmware/jobs/${id}/cancel`); draw(); }
  });
  let t;
  ctx.on('firmware_job', () => { clearTimeout(t); t = setTimeout(draw, 500); });
}

async function drift(body, ctx) {
  const alerts = await api.get('/alerts', { status: 'active', limit: 500 });
  const drifted = alerts.filter((a) => a.rule_name === 'Configuration drift');
  body.innerHTML = String(html`<div class="callout" style="margin-bottom:14px">Each device's running configuration is compared with its approved baseline every minute. Approve intended changes as the new baseline, or restore a backup to undo unauthorized ones.</div>
    <div class="card">${drifted.length ? html`<div class="list">${drifted.map((a) => html`<a class="list-item" href="#/devices/${a.device_id}?tab=config"><span class="sev-bar sev-warning"></span><div class="grow"><div class="title">${a.device_name}</div><div class="meta">${a.message} · ${a.room_name} · detected ${fmt.ago(a.created_at)}</div></div><span class="btn xs">Review</span></a>`)}</div>` : empty('All devices match their approved baselines', 'check-circle')}</div>`);
  void raw; void ctx;
}
