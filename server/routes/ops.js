// Alerts & alert rules, service-desk tickets, and remote support sessions.
import { all, get, run, insert, update, parse } from '../lib/db.js';
import { GET, POST, PUT, DEL, bad, notFound, broadcast } from '../lib/http.js';
import { audit } from '../lib/auth.js';
import { now } from '../lib/util.js';
import { alertEngine } from '../engine/alerts.js';
import { createTicket } from '../engine/tickets.js';
import { sim } from '../engine/simulator.js';
import { int, required, visible, canEdit, orgFilter, pickFields } from './common.js';

// ---------- alerts ----------
const ALERT_SELECT = `SELECT a.*, d.name device_name, d.category device_category, r.name room_name, s.name site_name, o.name org_name,
  ar.name rule_name, u.name assignee_name, t.number ticket_number
  FROM alerts a LEFT JOIN devices d ON d.id = a.device_id LEFT JOIN rooms r ON r.id = a.room_id LEFT JOIN sites s ON s.id = r.site_id
  LEFT JOIN organizations o ON o.id = a.org_id LEFT JOIN alert_rules ar ON ar.id = a.rule_id LEFT JOIN users u ON u.id = a.assignee_id
  LEFT JOIN tickets t ON t.id = a.ticket_id`;

GET('/api/alerts', (ctx) => {
  const of = orgFilter(ctx, 'a.org_id');
  let sql = `${ALERT_SELECT} WHERE 1=1 ${of.sql}`;
  const p = [...of.params];
  const q = ctx.query;
  if (q.status === 'active' || !q.status) sql += ` AND a.status != 'resolved'`;
  else if (q.status !== 'all') { sql += ' AND a.status = ?'; p.push(q.status); }
  if (q.severity) { sql += ' AND a.severity = ?'; p.push(q.severity); }
  if (q.room_id) { sql += ' AND a.room_id = ?'; p.push(int(q.room_id)); }
  if (q.device_id) { sql += ' AND a.device_id = ?'; p.push(int(q.device_id)); }
  if (q.site_id) { sql += ' AND r.site_id = ?'; p.push(int(q.site_id)); }
  if (q.rule_id) { sql += ' AND a.rule_id = ?'; p.push(int(q.rule_id)); }
  if (q.mine === '1') { sql += ' AND a.assignee_id = ?'; p.push(ctx.user.id); }
  if (q.q) { sql += ' AND (a.title LIKE ? OR a.message LIKE ?)'; p.push(`%${q.q}%`, `%${q.q}%`); }
  if (q.since) { sql += ' AND a.created_at >= ?'; p.push(int(q.since)); }
  sql += ` ORDER BY CASE a.status WHEN 'open' THEN 0 WHEN 'acknowledged' THEN 1 ELSE 2 END,
           CASE a.severity WHEN 'critical' THEN 0 WHEN 'major' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END, a.created_at DESC LIMIT ?`;
  p.push(Math.min(int(q.limit, 300), 1000));
  return all(sql, ...p);
});
GET('/api/alerts/counts', (ctx) => {
  const of = orgFilter(ctx, 'org_id');
  const rows = all(`SELECT severity, status, COUNT(*) n FROM alerts WHERE status != 'resolved' ${of.sql} GROUP BY severity, status`, ...of.params);
  const out = { critical: 0, major: 0, warning: 0, info: 0, open: 0, acknowledged: 0, total: 0 };
  for (const r of rows) { out[r.severity] += r.n; out[r.status] += r.n; out.total += r.n; }
  return out;
});
GET('/api/alerts/:id', (ctx) => {
  const a = visible(ctx, get(`${ALERT_SELECT} WHERE a.id = ?`, ctx.params.id), 'Alert');
  a.rule = parse(get('SELECT * FROM alert_rules WHERE id = ?', a.rule_id), 'notify');
  a.events = a.device_id ? all('SELECT * FROM device_events WHERE device_id = ? AND ts >= ? ORDER BY ts DESC LIMIT 30', a.device_id, a.created_at - 3600_000) : [];
  a.runs = all(`SELECT wr.id, wr.status, wr.started_at, w.name workflow_name FROM workflow_runs wr JOIN workflows w ON w.id = wr.workflow_id
                WHERE json_extract(wr.trigger_info, '$.alert_id') = ? ORDER BY wr.started_at DESC`, a.id);
  a.similar = a.device_id ? all(`SELECT id, title, created_at, resolved_at, resolved_by FROM alerts WHERE device_id = ? AND id != ? ORDER BY created_at DESC LIMIT 10`, a.device_id, a.id) : [];
  a.device = a.device_id ? sim.live(a.device_id) : null;
  return a;
});
function setAlert(ctx, id, fields, action) {
  const a = visible(ctx, get('SELECT * FROM alerts WHERE id = ?', id), 'Alert');
  update('alerts', a.id, { ...fields, updated_at: now() });
  const updated = get(`${ALERT_SELECT} WHERE a.id = ?`, a.id);
  broadcast('alert', updated, a.org_id);
  audit(ctx, action, 'alert', a.id);
  return updated;
}
POST('/api/alerts/:id/acknowledge', { role: 'technician' }, (ctx) => {
  const a = visible(ctx, get('SELECT * FROM alerts WHERE id = ?', ctx.params.id), 'Alert');
  if (a.status !== 'open') throw bad('Alert is not open');
  return setAlert(ctx, a.id, { status: 'acknowledged', acknowledged_at: now(), acknowledged_by: ctx.user.name, assignee_id: a.assignee_id || ctx.user.id }, 'alert.acknowledge');
});
POST('/api/alerts/:id/resolve', { role: 'technician' }, (ctx) => {
  const a = visible(ctx, get('SELECT * FROM alerts WHERE id = ?', ctx.params.id), 'Alert');
  if (a.status === 'resolved') throw bad('Alert already resolved');
  const r = alertEngine.resolve(a.id, ctx.user.name, ctx.body.resolution || 'Resolved manually');
  audit(ctx, 'alert.resolve', 'alert', a.id, { resolution: ctx.body.resolution });
  return r;
});
POST('/api/alerts/:id/assign', { role: 'technician' }, (ctx) => {
  const uid = ctx.body.user_id ? int(ctx.body.user_id) : null;
  return setAlert(ctx, ctx.params.id, { assignee_id: uid }, 'alert.assign');
});
POST('/api/alerts/:id/ticket', { role: 'technician' }, (ctx) => {
  const a = visible(ctx, get('SELECT * FROM alerts WHERE id = ?', ctx.params.id), 'Alert');
  if (a.ticket_id) throw bad('Alert already has a ticket');
  const t = createTicket({ orgId: a.org_id, roomId: a.room_id, deviceId: a.device_id, alertId: a.id, title: a.title, description: a.message,
    priority: ctx.body.priority || { critical: 'critical', major: 'high', warning: 'medium', info: 'low' }[a.severity], source: 'alert', requester: ctx.user.name });
  audit(ctx, 'ticket.create_from_alert', 'ticket', t.id, { alert: a.id });
  return t;
});
POST('/api/alerts/bulk', { role: 'technician' }, (ctx) => {
  const { ids, action } = ctx.body;
  if (!Array.isArray(ids)) throw bad('ids required');
  let n = 0;
  for (const id of ids) {
    const a = get('SELECT * FROM alerts WHERE id = ?', id);
    if (!a || (ctx.user.org_id && a.org_id !== ctx.user.org_id) || a.status === 'resolved') continue;
    if (action === 'acknowledge' && a.status === 'open') { update('alerts', a.id, { status: 'acknowledged', acknowledged_at: now(), acknowledged_by: ctx.user.name, updated_at: now() }); n++; }
    if (action === 'resolve') { alertEngine.resolve(a.id, ctx.user.name, 'Bulk resolved'); n++; }
  }
  broadcast('alert', { bulk: true }, ctx.org);
  audit(ctx, 'alert.bulk_' + action, 'alert', null, { count: n });
  return { updated: n };
});

// ---------- alert rules ----------
GET('/api/alert-rules', (ctx) => {
  const of = orgFilter(ctx, 'ar.org_id', true);
  return parse(all(`SELECT ar.*, o.name org_name,
      (SELECT COUNT(*) FROM alerts a WHERE a.rule_id = ar.id AND a.status != 'resolved') open_count,
      (SELECT COUNT(*) FROM alerts a WHERE a.rule_id = ar.id AND a.created_at >= ?) count_30d
    FROM alert_rules ar LEFT JOIN organizations o ON o.id = ar.org_id WHERE 1=1 ${of.sql} ORDER BY ar.severity = 'critical' DESC, ar.name`, now() - 30 * 86400_000, ...of.params), 'notify');
});
const RULE_FIELDS = ['name', 'description', 'severity', 'type', 'category', 'metric', 'operator', 'threshold', 'duration_s'];
function validateRule(b) {
  if (b.severity && !['critical', 'major', 'warning', 'info'].includes(b.severity)) throw bad('Invalid severity');
  if (b.type && !['offline', 'metric', 'firmware', 'warranty', 'drift', 'readiness'].includes(b.type)) throw bad('Invalid rule type');
  if (b.type === 'metric' && (!b.metric || !b.operator || b.threshold === undefined || b.threshold === '')) throw bad('Metric rules need metric, operator and threshold');
}
POST('/api/alert-rules', { role: 'manager' }, (ctx) => {
  const b = ctx.body;
  required(b, ['name', 'type', 'severity']);
  validateRule(b);
  const id = insert('alert_rules', { ...pickFields(b, RULE_FIELDS), org_id: ctx.user.org_id || (b.org_id ? int(b.org_id) : null), enabled: b.enabled === false ? 0 : 1,
    auto_resolve: b.auto_resolve === false ? 0 : 1, auto_ticket: b.auto_ticket ? 1 : 0, notify: b.notify || [], created_at: now() });
  alertEngine.load();
  audit(ctx, 'alert_rule.create', 'alert_rule', id, { name: b.name });
  return get('SELECT * FROM alert_rules WHERE id = ?', id);
});
PUT('/api/alert-rules/:id', { role: 'manager' }, (ctx) => {
  const r = visible(ctx, get('SELECT * FROM alert_rules WHERE id = ?', ctx.params.id), 'Rule');
  canEdit(ctx, r);
  const b = ctx.body;
  validateRule({ ...r, ...b });
  const f = pickFields(b, RULE_FIELDS);
  if (b.enabled !== undefined) f.enabled = b.enabled ? 1 : 0;
  if (b.auto_resolve !== undefined) f.auto_resolve = b.auto_resolve ? 1 : 0;
  if (b.auto_ticket !== undefined) f.auto_ticket = b.auto_ticket ? 1 : 0;
  if (b.notify) f.notify = b.notify;
  update('alert_rules', r.id, f);
  alertEngine.load();
  audit(ctx, 'alert_rule.update', 'alert_rule', r.id, f);
  return { ok: true };
});
DEL('/api/alert-rules/:id', { role: 'manager' }, (ctx) => {
  const r = visible(ctx, get('SELECT * FROM alert_rules WHERE id = ?', ctx.params.id), 'Rule');
  canEdit(ctx, r);
  run(`UPDATE alerts SET status = 'resolved', resolved_at = ?, resolved_by = ?, resolution = 'Rule deleted' WHERE rule_id = ? AND status != 'resolved'`, now(), ctx.user.name, r.id);
  run('DELETE FROM alert_rules WHERE id = ?', r.id);
  alertEngine.load();
  audit(ctx, 'alert_rule.delete', 'alert_rule', r.id, { name: r.name });
  return { ok: true };
});

// ---------- tickets ----------
const TICKET_SELECT = `SELECT t.*, r.name room_name, d.name device_name, u.name assignee_name, o.name org_name, s.name site_name
  FROM tickets t LEFT JOIN rooms r ON r.id = t.room_id LEFT JOIN devices d ON d.id = t.device_id LEFT JOIN users u ON u.id = t.assignee_id
  LEFT JOIN organizations o ON o.id = t.org_id LEFT JOIN sites s ON s.id = r.site_id`;
GET('/api/tickets', (ctx) => {
  const of = orgFilter(ctx, 't.org_id');
  let sql = `${TICKET_SELECT} WHERE 1=1 ${of.sql}`;
  const p = [...of.params];
  const q = ctx.query;
  if (q.status === 'open' || !q.status) sql += ` AND t.status NOT IN ('resolved','closed')`;
  else if (q.status !== 'all') { sql += ' AND t.status = ?'; p.push(q.status); }
  if (q.priority) { sql += ' AND t.priority = ?'; p.push(q.priority); }
  if (q.assignee_id) { sql += ' AND t.assignee_id = ?'; p.push(int(q.assignee_id)); }
  if (q.room_id) { sql += ' AND t.room_id = ?'; p.push(int(q.room_id)); }
  if (q.q) { sql += ' AND (t.title LIKE ? OR t.number LIKE ? OR t.external_ref LIKE ?)'; const l = `%${q.q}%`; p.push(l, l, l); }
  sql += ` ORDER BY CASE t.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, t.created_at DESC LIMIT ?`;
  p.push(Math.min(int(q.limit, 300), 1000));
  return all(sql, ...p);
});
GET('/api/tickets/:id', (ctx) => {
  const t = visible(ctx, get(`${TICKET_SELECT} WHERE t.id = ?`, ctx.params.id), 'Ticket');
  t.comments = all('SELECT * FROM ticket_comments WHERE ticket_id = ? ORDER BY created_at', t.id);
  t.alert = t.alert_id ? get('SELECT id, title, severity, status FROM alerts WHERE id = ?', t.alert_id) : null;
  t.device = t.device_id ? sim.live(t.device_id) : null;
  return t;
});
POST('/api/tickets', { role: 'technician' }, (ctx) => {
  const b = ctx.body;
  required(b, ['title']);
  let orgId = ctx.user.org_id || (b.org_id ? int(b.org_id) : ctx.org);
  if (b.room_id) { const r = visible(ctx, get('SELECT * FROM rooms WHERE id = ?', b.room_id), 'Room'); orgId = r.org_id; }
  if (!orgId) throw bad('Select an organization or room');
  const t = createTicket({ orgId, roomId: b.room_id ? int(b.room_id) : null, deviceId: b.device_id ? int(b.device_id) : null, title: b.title, description: b.description || '',
    priority: b.priority || 'medium', source: 'manual', requester: b.requester || ctx.user.name, category: b.category || 'Incident', assigneeId: b.assignee_id ? int(b.assignee_id) : null });
  audit(ctx, 'ticket.create', 'ticket', t.id, { title: b.title });
  return t;
});
PUT('/api/tickets/:id', { role: 'technician' }, (ctx) => {
  const t = visible(ctx, get('SELECT * FROM tickets WHERE id = ?', ctx.params.id), 'Ticket');
  const f = pickFields(ctx.body, ['title', 'description', 'priority', 'status', 'category', 'assignee_id']);
  if (f.status && !['new', 'in_progress', 'on_hold', 'resolved', 'closed'].includes(f.status)) throw bad('Invalid status');
  if (f.status && ['resolved', 'closed'].includes(f.status) && !t.resolved_at) f.resolved_at = now();
  if (f.status && !['resolved', 'closed'].includes(f.status)) f.resolved_at = null;
  update('tickets', t.id, { ...f, updated_at: now() });
  const changes = Object.entries(f).filter(([k]) => k !== 'resolved_at' && k !== 'description').map(([k, v]) => `${k} → ${v ?? '—'}`).join(', ');
  if (changes) insert('ticket_comments', { ticket_id: t.id, author: ctx.user.name, user_id: ctx.user.id, body: `Updated: ${changes}`, internal: 1, created_at: now() });
  broadcast('ticket', { id: t.id, updated: true }, t.org_id);
  audit(ctx, 'ticket.update', 'ticket', t.id, f);
  return get(`${TICKET_SELECT} WHERE t.id = ?`, t.id);
});
POST('/api/tickets/:id/comments', { role: 'technician' }, (ctx) => {
  const t = visible(ctx, get('SELECT * FROM tickets WHERE id = ?', ctx.params.id), 'Ticket');
  required(ctx.body, ['body']);
  const id = insert('ticket_comments', { ticket_id: t.id, author: ctx.user.name, user_id: ctx.user.id, body: String(ctx.body.body).slice(0, 5000), internal: ctx.body.internal ? 1 : 0, created_at: now() });
  update('tickets', t.id, { updated_at: now() });
  broadcast('ticket', { id: t.id, comment: true }, t.org_id);
  return get('SELECT * FROM ticket_comments WHERE id = ?', id);
});

// ---------- remote support ----------
GET('/api/support/sessions', (ctx) => {
  const of = orgFilter(ctx, 'ss.org_id');
  let sql = `SELECT ss.*, r.name room_name, s.name site_name, o.name org_name,
      (SELECT body FROM support_messages m WHERE m.session_id = ss.id ORDER BY m.created_at DESC LIMIT 1) last_message
    FROM support_sessions ss JOIN rooms r ON r.id = ss.room_id JOIN sites s ON s.id = r.site_id JOIN organizations o ON o.id = ss.org_id WHERE 1=1 ${of.sql}`;
  const p = [...of.params];
  if (ctx.query.status === 'active' || !ctx.query.status) sql += ` AND ss.status IN ('waiting','active')`;
  else if (ctx.query.status !== 'all') { sql += ' AND ss.status = ?'; p.push(ctx.query.status); }
  return all(sql + ` ORDER BY CASE ss.status WHEN 'waiting' THEN 0 WHEN 'active' THEN 1 ELSE 2 END, ss.created_at DESC LIMIT 100`, ...p);
});
GET('/api/support/sessions/:id', (ctx) => {
  const s = visible(ctx, get(`SELECT ss.*, r.name room_name, r.panel_token FROM support_sessions ss JOIN rooms r ON r.id = ss.room_id WHERE ss.id = ?`, ctx.params.id), 'Session');
  s.messages = all('SELECT * FROM support_messages WHERE session_id = ? ORDER BY created_at', s.id);
  s.devices = parse(all('SELECT id, name, category, status, power, state, manufacturer, model FROM devices WHERE room_id = ? ORDER BY category, name', s.room_id), 'state');
  for (const d of s.devices) { const l = sim.live(d.id); if (l) Object.assign(d, l); }
  s.alerts = all(`SELECT id, title, severity, status, created_at FROM alerts WHERE room_id = ? AND status != 'resolved'`, s.room_id);
  s.booking = get(`SELECT title, organizer, start_at, end_at FROM bookings WHERE room_id = ? AND start_at <= ? AND end_at > ? AND status = 'in_progress'`, s.room_id, now(), now());
  delete s.panel_token;
  return s;
});
function postSupportMessage(s, sender, name, body) {
  const t = now();
  const id = insert('support_messages', { session_id: s.id, sender, name, body, created_at: t });
  broadcast('support_message', { session_id: s.id, id, sender, name, body, created_at: t }, s.org_id);
}
POST('/api/support/sessions/:id/accept', { role: 'technician' }, (ctx) => {
  const s = visible(ctx, get('SELECT * FROM support_sessions WHERE id = ?', ctx.params.id), 'Session');
  if (s.status === 'closed') throw bad('Session is closed');
  update('support_sessions', s.id, { status: 'active', tech_id: ctx.user.id, tech_name: ctx.user.name, accepted_at: s.accepted_at || now() });
  postSupportMessage(s, 'system', 'RoomOps', `${ctx.user.name} has joined and can see your room's equipment.`);
  broadcast('support', { id: s.id, status: 'active', tech_name: ctx.user.name }, s.org_id);
  audit(ctx, 'support.accept', 'support_session', s.id);
  return { ok: true };
});
POST('/api/support/sessions/:id/messages', { role: 'technician' }, (ctx) => {
  const s = visible(ctx, get('SELECT * FROM support_sessions WHERE id = ?', ctx.params.id), 'Session');
  if (s.status === 'closed') throw bad('Session is closed');
  required(ctx.body, ['body']);
  if (s.status === 'waiting') update('support_sessions', s.id, { status: 'active', tech_id: ctx.user.id, tech_name: ctx.user.name, accepted_at: now() });
  postSupportMessage(s, 'tech', ctx.user.name, String(ctx.body.body).slice(0, 2000));
  return { ok: true };
});
POST('/api/support/sessions/:id/close', { role: 'technician' }, (ctx) => {
  const s = visible(ctx, get('SELECT * FROM support_sessions WHERE id = ?', ctx.params.id), 'Session');
  update('support_sessions', s.id, { status: 'closed', closed_at: now() });
  postSupportMessage(s, 'system', 'RoomOps', ctx.body.note ? `Session closed: ${ctx.body.note}` : 'Session closed by technician. Thanks!');
  broadcast('support', { id: s.id, status: 'closed' }, s.org_id);
  audit(ctx, 'support.close', 'support_session', s.id);
  return { ok: true };
});
POST('/api/support/sessions/:id/ticket', { role: 'technician' }, (ctx) => {
  const s = visible(ctx, get('SELECT ss.*, r.name room_name FROM support_sessions ss JOIN rooms r ON r.id = ss.room_id WHERE ss.id = ?', ctx.params.id), 'Session');
  if (s.ticket_id) throw bad('Ticket already created');
  const msgs = all('SELECT name, body FROM support_messages WHERE session_id = ? ORDER BY created_at', s.id).map((m) => `${m.name}: ${m.body}`).join('\n');
  const t = createTicket({ orgId: s.org_id, roomId: s.room_id, title: `${s.room_name}: ${s.issue}`, description: `From remote support session #${s.id}\n\n${msgs}`,
    priority: ctx.body.priority || 'medium', source: 'support', requester: s.requester });
  update('support_sessions', s.id, { ticket_id: t.id });
  postSupportMessage(s, 'system', 'RoomOps', `Ticket ${t.number} opened for follow-up.`);
  return t;
});
POST('/api/support/sessions', { role: 'technician' }, (ctx) => {
  required(ctx.body, ['room_id']);
  const r = visible(ctx, get('SELECT * FROM rooms WHERE id = ?', ctx.body.room_id), 'Room');
  const id = insert('support_sessions', { org_id: r.org_id, room_id: r.id, status: 'active', issue: ctx.body.issue || 'Proactive check-in', requester: ctx.user.name,
    tech_id: ctx.user.id, tech_name: ctx.user.name, created_at: now(), accepted_at: now() });
  const s = get('SELECT * FROM support_sessions WHERE id = ?', id);
  postSupportMessage(s, 'system', 'RoomOps', `${ctx.user.name} opened a support session with this room.`);
  broadcast('support', { ...s, room_name: r.name, created: true }, r.org_id);
  return s;
});
