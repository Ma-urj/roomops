// Workflow builder: trigger + ordered action steps with pass/fail branching.
import { api } from '../api.js';
import { html, raw, icon, fmt, esc, toast, confirmDlg, runBadge, empty, CAT_LABEL, ROOM_TYPES } from '../ui.js';
import { runLog } from './_shared.js';
import { triggerText, showRun } from './automation.js';

const CRON_PRESETS = [['0 7 * * 1-5', 'Weekdays 07:00'], ['0 20 * * *', 'Every day 20:00'], ['0 2 * * *', 'Every day 02:00'], ['*/15 * * * *', 'Every 15 minutes'], ['0 * * * *', 'Hourly'], ['0 3 * * 0', 'Sundays 03:00']];

export default {
  async render(el, ctx) {
    const isNew = ctx.params.id === 'new';
    const [meta, drivers, rules, sites, rooms] = await Promise.all([api.get('/workflows/meta'), api.get('/drivers'), api.get('/alert-rules'), api.get('/sites'), api.get('/rooms')]);
    const cmdByCat = {};
    for (const d of drivers) for (const c of d.commands || []) { (cmdByCat[d.category] ||= new Map()).set(c.name, c.label); }
    let wf = isNew ? { name: 'New workflow', description: '', category: 'automation', enabled: true, trigger: { type: 'manual' }, steps: [{ type: 'notify', channel: 'in_app', subject: 'Hello', message: '' }], runs: [] } : await api.get(`/workflows/${ctx.params.id}`);
    const editable = ctx.can('manager') && (!ctx.me.user.org_id || wf.org_id || isNew);
    const devOptions = async () => (await api.get('/devices')).map((d) => ({ value: d.id, label: `${d.name}` }));
    let devices = null;

    const sel = (k, options, value, attrs = '') => html`<select data-k="${k}" ${raw(attrs)}>${options.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, fmt.label(o)]; return html`<option value="${v}" ${String(v) === String(value ?? '') ? raw('selected') : ''}>${l}</option>`; })}</select>`;
    const inp = (k, value, attrs = '') => html`<input data-k="${k}" value="${value ?? ''}" ${raw(attrs)}>`;
    const fld = (label, control, wide = false) => html`<div class="field ${wide ? 'wide' : ''}"><label>${label}</label>${control}</div>`;

    const triggerFields = () => {
      const t = wf.trigger;
      const out = [fld('Trigger', sel('trigger.type', Object.entries(meta.triggers).map(([k, v]) => [k, v.label]), t.type))];
      if (t.type === 'schedule') out.push(fld('Cron expression (min hour day month weekday)', inp('trigger.cron', t.cron, 'placeholder="0 7 * * 1-5" class="mono"')), fld('Presets', sel('trigger.cron', [['', 'Choose preset…'], ...CRON_PRESETS], '')));
      if (t.type === 'alert') out.push(fld('Alert rule', sel('trigger.rule_id', [['', 'Any rule'], ...rules.map((r) => [r.id, r.name])], t.rule_id)), fld('Device category', sel('trigger.category', [['', 'Any'], ...Object.entries(CAT_LABEL)], t.category)),
        fld('Severities', html`<div class="chips-select">${['critical', 'major', 'warning', 'info'].map((s) => html`<label class="chip-check"><input type="checkbox" data-sev="${s}" ${(t.severity || []).includes(s) ? raw('checked') : ''}><span>${fmt.label(s)}</span></label>`)}</div>`, true));
      if (t.type === 'device_status') out.push(fld('Becomes', sel('trigger.to', ['offline', 'online', 'rebooting'], t.to)), fld('Device category', sel('trigger.category', [['', 'Any'], ...Object.entries(CAT_LABEL)], t.category)));
      if (t.type === 'booking_start' || t.type === 'booking_end') out.push(fld('Offset (minutes, negative = before)', inp('trigger.offset_min', t.offset_min ?? 0, 'type="number"')));
      if (t.type === 'occupancy_vacant') out.push(fld('Vacant for (minutes)', inp('trigger.after_min', t.after_min ?? 15, 'type="number" min="1"')));
      if (t.type === 'webhook' && !isNew) out.push(fld('Webhook URL (POST)', html`<input readonly class="mono" value="${location.origin}/api/hooks/workflows/${wf.id}/${wf.hook_token || '(manager only)'}">`, true));
      const s = t.scope || {};
      out.push(fld('Limit to site', sel('trigger.scope.site_id', [['', 'All sites'], ...sites.map((x) => [x.id, x.name])], s.site_id)),
        fld('Limit to room types', html`<div class="chips-select">${ROOM_TYPES.map((rt) => html`<label class="chip-check"><input type="checkbox" data-rt="${rt}" ${(s.room_types || []).includes(rt) ? raw('checked') : ''}><span>${fmt.label(rt)}</span></label>`)}</div>`, true));
      return out;
    };

    const targetOpts = { device: [['trigger_device', 'Triggering device'], ['device', 'Specific device'], ['room_category', 'Devices in triggering room (by category)'], ['scope_category', 'All devices in scope (by category)']],
      room: [['trigger_room', 'Triggering room'], ['room', 'Specific room'], ['scope', 'All rooms in scope']] };

    const stepFields = (s, i) => {
      const k = (f) => `steps.${i}.${f}`;
      const out = [fld('Action', sel(k('type'), Object.entries(meta.steps).map(([key, v]) => [key, v.label]), s.type)),
        fld('Run when', sel(k('when'), [['always', 'Always'], ['check_passed', 'Previous check passed'], ['check_failed', 'Previous check failed']], s.when || 'always'))];
      const devTarget = () => {
        out.push(fld('Target', sel(k('target'), s.type === 'power_cycle' || s.type === 'set_maintenance' ? targetOpts.device.slice(0, 2) : targetOpts.device, s.target || 'trigger_device')));
        if (s.target === 'device') out.push(fld('Device', devices ? sel(k('device_id'), devices.map((d) => [d.value, d.label]), s.device_id) : html`<span class="muted small">Loading…</span>`));
        if (['room_category', 'scope_category'].includes(s.target)) out.push(fld('Category', sel(k('category'), Object.entries(CAT_LABEL), s.category)));
      };
      const roomTarget = () => {
        out.push(fld('Target', sel(k('target'), targetOpts.room, s.target || 'trigger_room')));
        if (s.target === 'room') out.push(fld('Room', sel(k('room_id'), rooms.map((r) => [r.id, `${r.name} — ${r.site_name}`]), s.room_id)));
      };
      switch (s.type) {
        case 'room_power': roomTarget(); out.push(fld('Power', sel(k('state'), [['on', 'On'], ['off', 'Off']], s.state || 'on'))); break;
        case 'device_command': {
          devTarget();
          const cat = s.category || (s.target === 'device' ? null : null);
          const cmds = cat && cmdByCat[cat] ? [...cmdByCat[cat].entries()] : [...new Map(Object.values(cmdByCat).flatMap((m) => [...m.entries()])).entries()];
          out.push(fld('Command', sel(k('command'), cmds.map(([n, l]) => [n, `${l} (${n})`]), s.command)), fld('Parameters (JSON)', inp(k('params'), JSON.stringify(s.params || {}), 'class="mono" data-json="1"'), true));
          break;
        }
        case 'power_cycle': devTarget(); break;
        case 'set_maintenance': devTarget(); out.push(fld('Maintenance', sel(k('on'), [['true', 'Enable'], ['false', 'Disable']], String(!!s.on)))); break;
        case 'delay': out.push(fld('Seconds', inp(k('seconds'), s.seconds ?? 30, 'type="number" min="1" max="900"'))); break;
        case 'check_device':
          devTarget();
          out.push(fld('Check', sel(k('mode'), [['status', 'Device status'], ['metric', 'Telemetry value']], s.metric ? 'metric' : 'status')));
          if (s.metric || s.mode === 'metric') out.push(fld('Metric', inp(k('metric'), s.metric, 'placeholder="registered"')), fld('Operator', sel(k('operator'), ['==', '!=', '>', '<', '>=', '<='], s.operator || '==')), fld('Value', inp(k('value'), s.value)));
          else out.push(fld('Expect status', sel(k('expect'), ['online', 'offline'], s.expect || 'online')));
          break;
        case 'run_readiness': roomTarget(); break;
        case 'notify': out.push(fld('Channel', sel(k('channel'), [['in_app', 'In-app'], ['email', 'Email'], ['teams', 'Microsoft Teams'], ['slack', 'Slack'], ['sms', 'SMS'], ['webhook', 'Webhook']], s.channel || 'in_app')),
          fld('Recipient (optional)', inp(k('to'), s.to, 'placeholder="av-team@example.com"')), fld('Subject', inp(k('subject'), s.subject), true), fld('Message', html`<textarea data-k="${k('message')}" rows="2">${s.message || ''}</textarea>`, true)); break;
        case 'create_ticket': out.push(fld('Priority', sel(k('priority'), ['critical', 'high', 'medium', 'low'], s.priority || 'medium')), fld('Title', inp(k('title'), s.title), true), fld('Description', html`<textarea data-k="${k('description')}" rows="2">${s.description || ''}</textarea>`, true)); break;
        case 'resolve_alert': out.push(fld('Resolution note', inp(k('resolution'), s.resolution), true)); break;
        case 'http_request': out.push(fld('Method', sel(k('method'), ['POST', 'PUT', 'GET'], s.method || 'POST')), fld('URL', inp(k('url'), s.url, 'placeholder="https://…"'), true), fld('Body (template)', html`<textarea data-k="${k('body')}" rows="2" class="mono">${s.body || ''}</textarea>`, true)); break;
        default: break;
      }
      out.push(html`<label class="row small" style="align-self:end"><input type="checkbox" data-k="${k('stop_on_error')}" ${s.stop_on_error ? raw('checked') : ''}> Stop workflow if this step fails</label>`);
      return out;
    };

    const draw = () => {
      el.innerHTML = String(html`
        <div class="breadcrumb"><a href="#/automation">Workflows</a>${icon('chevron-right', 'xs')}<span>${isNew ? 'New' : wf.name}</span></div>
        <div class="page-head"><div style="flex:1;min-width:280px"><input data-k="name" value="${wf.name}" style="font-size:20px;font-weight:650;height:42px;width:100%;max-width:640px" ${editable ? '' : raw('disabled')} aria-label="Workflow name">
          <div class="row wrap" style="margin-top:8px">${sel('category', ['automation', 'self-healing', 'energy', 'support', 'maintenance'], wf.category, editable ? '' : 'disabled')}
            <label class="switch"><input type="checkbox" data-k="enabled" ${wf.enabled ? raw('checked') : ''} ${editable ? '' : raw('disabled')}><span class="slider"></span><span class="switch-label">${wf.enabled ? 'Enabled' : 'Disabled'}</span></label>
            ${!ctx.me.user.org_id && editable ? sel('org_id', [['', 'All customers'], ...ctx.me.orgs.map((o) => [o.id, o.name])], wf.org_id ?? '') : ''}
            ${!isNew ? html`<span class="small muted">${wf.run_count} runs · ${wf.last_run_at ? `last ${fmt.ago(wf.last_run_at)}` : 'never run'}</span>` : ''}</div></div>
          <div class="page-actions">${!isNew && ctx.can('technician') ? html`<button class="btn" data-act="run">${icon('play', 'sm')}Run now</button>` : ''}
            ${editable && !isNew ? html`<button class="btn ghost" data-act="delete">${icon('trash', 'sm')}</button>` : ''}
            ${editable ? html`<button class="btn primary" data-act="save">${icon('check', 'sm')}${isNew ? 'Create workflow' : 'Save'}</button>` : ''}</div></div>
        <div class="grid" style="grid-template-columns:minmax(0,1.7fr) minmax(0,1fr)">
          <div>
            <div class="field" style="margin-bottom:14px"><label>Description</label><textarea data-k="description" rows="2" ${editable ? '' : raw('disabled')}>${wf.description || ''}</textarea></div>
            <fieldset ${editable ? '' : raw('disabled')} style="border:0;padding:0;margin:0"><div class="wf-steps">
              <div class="wf-node trigger"><div class="wf-node-head"><span class="wf-num">${icon('play', 'xs')}</span><strong>When</strong><span class="small muted">${triggerText(wf.trigger)}</span></div><div class="wf-fields">${triggerFields()}</div></div>
              ${wf.steps.map((s, i) => html`<div class="wf-connector"></div><div class="wf-node"><div class="wf-node-head"><span class="wf-num">${i + 1}</span><strong>${meta.steps[s.type]?.label || s.type}</strong>
                ${s.when === 'check_passed' ? html`<span class="wf-cond pass">if check passed</span>` : s.when === 'check_failed' ? html`<span class="wf-cond fail">if check failed</span>` : ''}
                <span style="flex:1"></span>${editable ? html`<button class="btn xs ghost" data-move="${i}:-1" aria-label="Move up" ${i === 0 ? raw('disabled') : ''}>${icon('chevron-up', 'xs')}</button><button class="btn xs ghost" data-move="${i}:1" aria-label="Move down" ${i === wf.steps.length - 1 ? raw('disabled') : ''}>${icon('chevron-down', 'xs')}</button><button class="btn xs ghost" data-del-step="${i}" aria-label="Remove step">${icon('trash', 'xs')}</button>` : ''}</div>
                <div class="wf-fields">${stepFields(s, i)}</div></div>`)}
              ${editable ? html`<div class="wf-connector"></div><div><select id="add-step" aria-label="Add step"><option value="">+ Add step…</option>${Object.entries(meta.steps).map(([k, v]) => html`<option value="${k}">${v.label}</option>`)}</select></div>` : ''}
            </div></fieldset>
            <div class="callout" style="margin-top:16px"><strong>Template variables</strong> — use in messages and titles: <code>{{device.name}}</code> <code>{{room.name}}</code> <code>{{site.name}}</code> <code>{{alert.title}}</code> <code>{{alert.message}}</code> <code>{{booking.title}}</code> <code>{{now}}</code></div>
          </div>
          <div class="stack">
            <div class="card"><div class="card-head"><h3>${icon('history', 'sm')}Recent runs</h3></div><div class="body" style="padding:6px 0">
              ${wf.runs?.length ? html`<div class="list">${wf.runs.slice(0, 15).map((r) => html`<button class="list-item" style="background:none;border:0;width:100%;text-align:left;color:inherit;font:inherit;cursor:pointer" data-run-id="${r.id}"><div class="grow"><div class="title">${fmt.datetime(r.started_at)}</div><div class="meta">${r.trigger_info?.device_name || r.trigger_info?.room_name || fmt.label(r.trigger_info?.type)}</div></div>${runBadge(r.status)}</button>`)}</div>` : empty(isNew ? 'Save the workflow to start collecting runs' : 'No runs yet', 'history')}</div></div>
            ${wf.runs?.[0] ? html`<div class="card"><div class="card-head"><h3>Last run</h3>${runBadge(wf.runs[0].status)}</div><div class="body">${runLog(wf.runs[0].log)}</div></div>` : ''}
          </div>
        </div>`);
    };

    const setPath = (path, value) => {
      const parts = path.split('.');
      let o = wf;
      for (let i = 0; i < parts.length - 1; i++) { const p = parts[i]; o[p] ??= /^\d+$/.test(parts[i + 1]) ? [] : {}; o = o[p]; }
      o[parts[parts.length - 1]] = value;
    };
    const LAYOUT_KEYS = /(\.type|\.target|\.mode|\.category)$|^trigger\.type$|^enabled$/;
    el.addEventListener('change', async (e) => {
      const t = e.target;
      if (t.id === 'add-step' && t.value) { wf.steps.push({ type: t.value, when: 'always' }); draw(); return; }
      if (t.dataset.sev) { const set = new Set(wf.trigger.severity || []); t.checked ? set.add(t.dataset.sev) : set.delete(t.dataset.sev); wf.trigger.severity = [...set]; return; }
      if (t.dataset.rt) { wf.trigger.scope ||= {}; const set = new Set(wf.trigger.scope.room_types || []); t.checked ? set.add(t.dataset.rt) : set.delete(t.dataset.rt); wf.trigger.scope.room_types = [...set]; return; }
      const k = t.dataset.k;
      if (!k) return;
      let v = t.type === 'checkbox' ? t.checked : t.value;
      if (t.dataset.json) { try { v = JSON.parse(v || '{}'); } catch { toast('Parameters must be valid JSON', 'error'); return; } }
      if (/\.(seconds|offset_min|after_min)$/.test(k)) v = Number(v);
      if (/\.on$/.test(k)) v = v === 'true';
      if (k.endsWith('.mode')) { const i = Number(k.split('.')[1]); if (v === 'status') { delete wf.steps[i].metric; } else { wf.steps[i].metric = wf.steps[i].metric || 'registered'; } }
      else if (k === 'trigger.type') wf.trigger = { type: v, scope: wf.trigger.scope };
      else setPath(k, v);
      if (k.endsWith('.target') && v === 'device' && !devices) { devices = await devOptions(); }
      if (LAYOUT_KEYS.test(k) || k === 'trigger.cron') draw();
    });
    el.addEventListener('input', (e) => { const k = e.target.dataset.k; if (k && e.target.tagName !== 'SELECT' && e.target.type !== 'checkbox' && !e.target.dataset.json) setPath(k, e.target.value); });
    el.addEventListener('click', async (e) => {
      const mv = e.target.closest('[data-move]')?.dataset.move;
      if (mv) { const [i, d] = mv.split(':').map(Number); const s = wf.steps.splice(i, 1)[0]; wf.steps.splice(i + d, 0, s); draw(); return; }
      const ds = e.target.closest('[data-del-step]')?.dataset.delStep;
      if (ds != null) { wf.steps.splice(Number(ds), 1); draw(); return; }
      const rid = e.target.closest('[data-run-id]')?.dataset.runId;
      if (rid) { showRun(Number(rid), ctx); return; }
      const act = e.target.closest('[data-act]')?.dataset.act;
      try {
        if (act === 'save') {
          const payload = { name: wf.name, description: wf.description, category: wf.category, enabled: wf.enabled, trigger: wf.trigger, steps: wf.steps.map(({ mode, ...s }) => s), org_id: wf.org_id || null };
          if (isNew) { const r = await api.post('/workflows', payload); toast('Workflow created', 'success'); location.hash = `#/automation/${r.id}`; }
          else { await api.put(`/workflows/${wf.id}`, payload); toast('Workflow saved', 'success'); wf = await api.get(`/workflows/${wf.id}`); draw(); }
        }
        if (act === 'delete') { if (!(await confirmDlg(`Delete "${wf.name}"?`, { danger: true, confirm: 'Delete' }))) return; await api.del(`/workflows/${wf.id}`); toast('Workflow deleted', 'success'); location.hash = '#/automation'; }
        if (act === 'run') {
          let payload = {};
          if (wf.steps.some((s) => (s.target || 'trigger_room').startsWith('trigger_') && ['room_power', 'run_readiness', 'device_command', 'power_cycle', 'check_device'].includes(s.type))) {
            const room = rooms[0];
            payload = { room_id: room?.id };
            toast(`Running against ${room?.name} (manual test)`, 'info');
          }
          const r = await api.post(`/workflows/${wf.id}/run`, payload);
          showRun(r.run_id, ctx);
        }
      } catch (ex) { toast(ex.message, 'error'); }
    });
    if (wf.steps.some((s) => s.target === 'device')) devices = await devOptions();
    draw();
    ctx.on('workflow_run', async (x) => { if (x.workflow_id === wf.id && x.finished_at && !isNew) { const fresh = await api.get(`/workflows/${wf.id}`); wf.runs = fresh.runs; wf.run_count = fresh.run_count; wf.last_run_at = fresh.last_run_at; draw(); } });
    void esc;
  },
};
