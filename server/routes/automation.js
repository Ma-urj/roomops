// Workflow automation, run history, inbound workflow webhooks, and room readiness.
import { all, get, run, insert, update, parse } from '../lib/db.js';
import { GET, POST, PUT, DEL, bad, notFound, forbidden } from '../lib/http.js';
import { audit } from '../lib/auth.js';
import { now, token, describeCron, DAY } from '../lib/util.js';
import { workflowEngine, TRIGGER_TYPES, STEP_TYPES } from '../engine/workflows.js';
import { runRoom, roomsInScope, CHECK_GROUPS } from '../engine/readiness.js';
import { sim } from '../engine/simulator.js';
import { int, required, visible, canEdit, orgFilter } from './common.js';

export const WORKFLOW_TEMPLATES = [
  { key: 'self_heal_display', name: 'Self-heal offline displays', category: 'self-healing', description: 'Power-cycle the PDU outlet of an offline display, verify, then escalate.',
    trigger: { type: 'device_status', to: 'offline', category: 'display' },
    steps: [{ type: 'power_cycle', target: 'trigger_device' }, { type: 'delay', seconds: 45 }, { type: 'check_device', target: 'trigger_device', expect: 'online' },
      { type: 'create_ticket', when: 'check_failed', priority: 'high', title: '{{device.name}} offline after power-cycle' }] },
  { key: 'pre_meeting_wake', name: 'Wake room before meetings', category: 'automation', description: 'Turn the room on 10 minutes before each booking.',
    trigger: { type: 'booking_start', offset_min: -10 }, steps: [{ type: 'room_power', target: 'trigger_room', state: 'on' }] },
  { key: 'post_meeting_off', name: 'Power down after last meeting', category: 'energy', description: 'Turn the room off 10 minutes after a meeting ends if nobody is there.',
    trigger: { type: 'booking_end', offset_min: 10 }, steps: [{ type: 'room_power', target: 'trigger_room', state: 'off' }] },
  { key: 'vacancy_off', name: 'Vacancy power-down', category: 'energy', description: 'Room empty for 20 minutes with equipment on → switch off.',
    trigger: { type: 'occupancy_vacant', after_min: 20 }, steps: [{ type: 'room_power', target: 'trigger_room', state: 'off' }] },
  { key: 'nightly_reboot', name: 'Nightly PC reboot', category: 'maintenance', description: 'Reboot room PCs at 02:00 to apply updates and clear memory.',
    trigger: { type: 'schedule', cron: '0 2 * * *' }, steps: [{ type: 'device_command', target: 'scope_category', category: 'pc', command: 'reboot' }] },
  { key: 'critical_page', name: 'Page on critical alerts', category: 'support', description: 'Send critical alerts to Teams, Slack and SMS.',
    trigger: { type: 'alert', severity: ['critical'] },
    steps: [{ type: 'notify', channel: 'teams', subject: '{{alert.title}}', message: '{{room.name}} — {{alert.message}}' }, { type: 'notify', channel: 'sms', message: 'CRITICAL {{alert.title}}' }] },
  { key: 'readiness_morning', name: 'Morning readiness + dispatch', category: 'support', description: 'Run readiness at 06:30 and ticket any room that fails.',
    trigger: { type: 'schedule', cron: '30 6 * * 1-5' }, steps: [{ type: 'run_readiness', target: 'scope' }, { type: 'notify', when: 'check_failed', channel: 'email', subject: 'Rooms failed morning readiness', message: 'See RoomOps readiness report.' }] },
  { key: 'lamp_ticket', name: 'Projector lamp replacement', category: 'maintenance', description: 'Open a low-priority ticket when a lamp passes 90%.',
    trigger: { type: 'alert', severity: [], category: 'projector' }, steps: [{ type: 'create_ticket', priority: 'low', title: 'Replace lamp: {{device.name}}' }] },
];

GET('/api/workflows/meta', () => ({ triggers: TRIGGER_TYPES, steps: STEP_TYPES, templates: WORKFLOW_TEMPLATES }));

GET('/api/workflows', (ctx) => {
  const of = orgFilter(ctx, 'w.org_id', true);
  const rows = parse(all(`SELECT w.*, o.name org_name FROM workflows w LEFT JOIN organizations o ON o.id = w.org_id WHERE 1=1 ${of.sql} ORDER BY w.category, w.name`, ...of.params), 'trigger', 'steps');
  const since = now() - 7 * DAY;
  const stats = all(`SELECT workflow_id, COUNT(*) n, SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) ok FROM workflow_runs WHERE started_at >= ? GROUP BY workflow_id`, since);
  const sm = new Map(stats.map((s) => [s.workflow_id, s]));
  for (const w of rows) {
    w.runs_7d = sm.get(w.id)?.n || 0;
    w.success_7d = sm.get(w.id)?.ok || 0;
    if (w.trigger?.type === 'schedule') w.trigger.description = describeCron(w.trigger.cron);
    if (!['manager', 'admin'].includes(ctx.user.role)) delete w.hook_token;
  }
  return rows;
});
GET('/api/workflows/:id', (ctx) => {
  const w = visible(ctx, parse(get('SELECT * FROM workflows WHERE id = ?', ctx.params.id), 'trigger', 'steps'), 'Workflow');
  w.runs = parse(all('SELECT * FROM workflow_runs WHERE workflow_id = ? ORDER BY started_at DESC LIMIT 30', w.id), 'trigger_info', 'log');
  if (!['manager', 'admin'].includes(ctx.user.role)) delete w.hook_token;
  return w;
});
function validateWorkflow(b) {
  if (!b.trigger?.type || !TRIGGER_TYPES[b.trigger.type]) throw bad('Choose a valid trigger');
  if (!Array.isArray(b.steps) || !b.steps.length) throw bad('Add at least one step');
  for (const s of b.steps) if (!STEP_TYPES[s.type]) throw bad(`Unknown step type ${s.type}`);
  if (b.trigger.type === 'schedule' && !/^(\S+\s+){4}\S+$/.test(b.trigger.cron || '')) throw bad('Schedule needs a 5-field cron expression');
  for (const s of b.steps) if (s.type === 'http_request' && !/^https?:\/\//.test(s.url || '')) throw bad('HTTP step needs a valid URL');
}
POST('/api/workflows', { role: 'manager' }, (ctx) => {
  const b = ctx.body;
  required(b, ['name']);
  validateWorkflow(b);
  const id = insert('workflows', { org_id: ctx.user.org_id || (b.org_id ? int(b.org_id) : null), name: b.name, description: b.description || '', category: b.category || 'automation',
    enabled: b.enabled === false ? 0 : 1, trigger: b.trigger, steps: b.steps, hook_token: token(16), created_by: ctx.user.name, created_at: now(), updated_at: now() });
  workflowEngine.load();
  audit(ctx, 'workflow.create', 'workflow', id, { name: b.name });
  return get('SELECT * FROM workflows WHERE id = ?', id);
});
PUT('/api/workflows/:id', { role: 'manager' }, (ctx) => {
  const w = visible(ctx, parse(get('SELECT * FROM workflows WHERE id = ?', ctx.params.id), 'trigger', 'steps'), 'Workflow');
  canEdit(ctx, w);
  const b = { ...w, ...ctx.body };
  validateWorkflow(b);
  update('workflows', w.id, { name: b.name, description: b.description, category: b.category, enabled: b.enabled ? 1 : 0, trigger: b.trigger, steps: b.steps, updated_at: now() });
  workflowEngine.load();
  audit(ctx, 'workflow.update', 'workflow', w.id, { name: b.name, enabled: b.enabled });
  return { ok: true };
});
DEL('/api/workflows/:id', { role: 'manager' }, (ctx) => {
  const w = visible(ctx, get('SELECT * FROM workflows WHERE id = ?', ctx.params.id), 'Workflow');
  canEdit(ctx, w);
  run('DELETE FROM workflows WHERE id = ?', w.id);
  workflowEngine.load();
  audit(ctx, 'workflow.delete', 'workflow', w.id, { name: w.name });
  return { ok: true };
});
POST('/api/workflows/:id/run', { role: 'technician' }, (ctx) => {
  const w = visible(ctx, parse(get('SELECT * FROM workflows WHERE id = ?', ctx.params.id), 'trigger', 'steps'), 'Workflow');
  const trig = { type: 'manual', by: ctx.user.name };
  if (ctx.body.room_id) trig.room = visible(ctx, get('SELECT id, org_id, site_id, building_id, name, type, platform FROM rooms WHERE id = ?', ctx.body.room_id), 'Room');
  if (ctx.body.device_id) {
    const d = visible(ctx, get('SELECT * FROM devices WHERE id = ?', ctx.body.device_id), 'Device');
    trig.device = sim.devices.get(d.id);
    trig.room ??= get('SELECT id, org_id, site_id, building_id, name, type, platform FROM rooms WHERE id = ?', d.room_id);
  }
  const runId = workflowEngine.execute(w, trig, ctx.user.name);
  audit(ctx, 'workflow.run', 'workflow', w.id);
  return { run_id: runId };
});
GET('/api/workflow-runs', (ctx) => {
  const of = orgFilter(ctx, 'wr.org_id', true);
  let sql = `SELECT wr.*, w.name workflow_name, w.category FROM workflow_runs wr JOIN workflows w ON w.id = wr.workflow_id WHERE 1=1 ${of.sql}`;
  const p = [...of.params];
  if (ctx.query.workflow_id) { sql += ' AND wr.workflow_id = ?'; p.push(int(ctx.query.workflow_id)); }
  if (ctx.query.status) { sql += ' AND wr.status = ?'; p.push(ctx.query.status); }
  sql += ' ORDER BY wr.started_at DESC LIMIT ?';
  p.push(Math.min(int(ctx.query.limit, 100), 500));
  return parse(all(sql, ...p), 'trigger_info', 'log');
});
GET('/api/workflow-runs/:id', (ctx) => {
  const r = visible(ctx, parse(get('SELECT wr.*, w.name workflow_name FROM workflow_runs wr JOIN workflows w ON w.id = wr.workflow_id WHERE wr.id = ?', ctx.params.id), 'trigger_info', 'log'), 'Run');
  return r;
});

// Inbound webhook — lets external systems (BMS, ITSM, monitoring) trigger a workflow.
POST('/api/hooks/workflows/:id/:token', { auth: false }, (ctx) => {
  const w = parse(get('SELECT * FROM workflows WHERE id = ?', ctx.params.id), 'trigger', 'steps');
  if (!w || !w.hook_token || w.hook_token !== ctx.params.token) throw notFound('Workflow');
  if (!w.enabled) throw forbidden('Workflow is disabled');
  const trig = { type: 'webhook', payload: ctx.body };
  if (ctx.body?.room_id) trig.room = get('SELECT id, org_id, site_id, building_id, name, type, platform FROM rooms WHERE id = ?', int(ctx.body.room_id));
  if (w.org_id && trig.room && trig.room.org_id !== w.org_id) throw forbidden('Room not in workflow scope');
  const runId = workflowEngine.execute(w, trig, 'webhook');
  return { accepted: true, run_id: runId };
});

// ---------- readiness ----------
GET('/api/readiness/meta', () => ({ groups: CHECK_GROUPS }));
GET('/api/readiness/summary', (ctx) => {
  const of = orgFilter(ctx, 'r.org_id');
  const rooms = all(`SELECT r.id, r.name, r.type, r.readiness_status, r.readiness_score, r.readiness_at, s.name site_name, b.name building_name, o.name org_name,
      (SELECT MIN(start_at) FROM bookings bk WHERE bk.room_id = r.id AND bk.start_at > ? AND bk.status = 'scheduled') next_booking_at
    FROM rooms r JOIN sites s ON s.id = r.site_id JOIN buildings b ON b.id = r.building_id JOIN organizations o ON o.id = r.org_id WHERE 1=1 ${of.sql}
    ORDER BY CASE r.readiness_status WHEN 'not_ready' THEN 0 WHEN 'degraded' THEN 1 ELSE 2 END, r.name`, now(), ...of.params);
  const counts = { ready: 0, degraded: 0, not_ready: 0, untested: 0 };
  for (const r of rooms) counts[r.readiness_status || 'untested']++;
  const since = now() - 14 * DAY;
  const ofr = orgFilter(ctx, 'org_id');
  const trend = all(`SELECT date(run_at / 1000, 'unixepoch', 'localtime') day, COUNT(*) n, SUM(CASE WHEN status = 'ready' THEN 1 ELSE 0 END) ready,
      SUM(CASE WHEN status = 'degraded' THEN 1 ELSE 0 END) degraded, SUM(CASE WHEN status = 'not_ready' THEN 1 ELSE 0 END) not_ready, AVG(score) avg_score
    FROM readiness_results WHERE run_at >= ? ${ofr.sql} GROUP BY day ORDER BY day`, since, ...ofr.params);
  const failing = all(`SELECT checks FROM readiness_results WHERE run_at >= ? AND status != 'ready' ${ofr.sql} ORDER BY run_at DESC LIMIT 300`, now() - 7 * DAY, ...ofr.params);
  const failCounts = {};
  for (const f of failing) {
    let checks = [];
    try { checks = JSON.parse(f.checks || '[]'); } catch { /* ignore */ }
    for (const d of checks) for (const c of d.checks || []) if (!c.pass) failCounts[c.name] = (failCounts[c.name] || 0) + 1;
  }
  const top_failures = Object.entries(failCounts).map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n).slice(0, 8);
  return { rooms, counts, trend, top_failures };
});
GET('/api/readiness/results', (ctx) => {
  const of = orgFilter(ctx, 'rr.org_id');
  let sql = `SELECT rr.*, r.name room_name FROM readiness_results rr JOIN rooms r ON r.id = rr.room_id WHERE 1=1 ${of.sql}`;
  const p = [...of.params];
  if (ctx.query.room_id) { sql += ' AND rr.room_id = ?'; p.push(int(ctx.query.room_id)); }
  if (ctx.query.status) { sql += ' AND rr.status = ?'; p.push(ctx.query.status); }
  sql += ' ORDER BY rr.run_at DESC LIMIT ?';
  p.push(Math.min(int(ctx.query.limit, 50), 500));
  const rows = all(sql, ...p);
  if (ctx.query.full !== '1') for (const r of rows) delete r.checks;
  else parse(rows, 'checks');
  return rows;
});
GET('/api/readiness/results/:id', (ctx) => visible(ctx, parse(get('SELECT rr.*, r.name room_name FROM readiness_results rr JOIN rooms r ON r.id = rr.room_id WHERE rr.id = ?', ctx.params.id), 'checks'), 'Result'));
POST('/api/readiness/run', { role: 'technician' }, (ctx) => {
  let rooms;
  if (Array.isArray(ctx.body.room_ids) && ctx.body.room_ids.length) rooms = ctx.body.room_ids.map((id) => visible(ctx, get('SELECT id, org_id FROM rooms WHERE id = ?', id), 'Room'));
  else rooms = roomsInScope({ site_id: ctx.body.site_id, room_types: ctx.body.room_types }, ctx.org);
  const profile = ctx.body.profile_id ? parse(get('SELECT * FROM readiness_profiles WHERE id = ?', ctx.body.profile_id), 'scope', 'checks') : null;
  const results = rooms.map((r) => runRoom(r.id, { trigger: 'manual', actor: ctx.user.name, profile }));
  audit(ctx, 'readiness.run_bulk', 'room', null, { rooms: rooms.length });
  return { tested: results.length, ready: results.filter((r) => r.status === 'ready').length, degraded: results.filter((r) => r.status === 'degraded').length,
    not_ready: results.filter((r) => r.status === 'not_ready').length, results: results.map(({ checks, ...rest }) => rest) };
});
GET('/api/readiness/profiles', (ctx) => {
  const of = orgFilter(ctx, 'org_id', true);
  return parse(all(`SELECT * FROM readiness_profiles WHERE 1=1 ${of.sql} ORDER BY name`, ...of.params), 'scope', 'checks').map((p) => ({ ...p, schedule_text: describeCron(p.schedule) }));
});
POST('/api/readiness/profiles', { role: 'manager' }, (ctx) => {
  const b = ctx.body;
  required(b, ['name']);
  if (!b.schedule && !b.before_meeting_min) throw bad('Set a schedule or a pre-meeting offset');
  const id = insert('readiness_profiles', { org_id: ctx.user.org_id || (b.org_id ? int(b.org_id) : null), name: b.name, description: b.description || '', enabled: b.enabled === false ? 0 : 1,
    schedule: b.schedule || null, before_meeting_min: b.before_meeting_min ? int(b.before_meeting_min) : null, scope: b.scope || {}, checks: b.checks || CHECK_GROUPS.map((g) => g.key), created_at: now() });
  audit(ctx, 'readiness_profile.create', 'readiness_profile', id, { name: b.name });
  return { id };
});
PUT('/api/readiness/profiles/:id', { role: 'manager' }, (ctx) => {
  const p = visible(ctx, get('SELECT * FROM readiness_profiles WHERE id = ?', ctx.params.id), 'Profile');
  canEdit(ctx, p);
  const b = ctx.body;
  update('readiness_profiles', p.id, { name: b.name ?? p.name, description: b.description ?? p.description, enabled: b.enabled !== undefined ? (b.enabled ? 1 : 0) : p.enabled,
    schedule: b.schedule !== undefined ? (b.schedule || null) : p.schedule, before_meeting_min: b.before_meeting_min !== undefined ? (int(b.before_meeting_min) || null) : p.before_meeting_min,
    scope: b.scope ?? JSON.parse(p.scope || '{}'), checks: b.checks ?? JSON.parse(p.checks || '[]') });
  audit(ctx, 'readiness_profile.update', 'readiness_profile', p.id);
  return { ok: true };
});
DEL('/api/readiness/profiles/:id', { role: 'manager' }, (ctx) => {
  const p = visible(ctx, get('SELECT * FROM readiness_profiles WHERE id = ?', ctx.params.id), 'Profile');
  canEdit(ctx, p);
  run('DELETE FROM readiness_profiles WHERE id = ?', p.id);
  return { ok: true };
});
