// Organizations (MSP portfolio), sites, buildings, gateways, rooms, bookings and room control panels.
import { all, get, run, insert, update, parse, tx } from '../lib/db.js';
import { GET, POST, PUT, DEL, bad, notFound, forbidden, broadcast } from '../lib/http.js';
import { audit } from '../lib/auth.js';
import { now, token, slugify, DAY, HOUR, MIN, startOfDay, dayKey } from '../lib/util.js';
import { sim } from '../engine/simulator.js';
import { runRoom } from '../engine/readiness.js';
import { restartGateway } from '../engine/jobs.js';
import { emit } from '../lib/bus.js';
import { CATEGORIES, commandsFor } from '../domain/categories.js';
import { int, required, visible, orgFilter, orgIdForCreate, pickFields } from './common.js';

// ---------- organizations ----------
GET('/api/organizations', (ctx) => {
  const where = ctx.user.org_id ? 'WHERE o.id = ' + Number(ctx.user.org_id) : '';
  const rows = parse(all(`SELECT o.*,
      (SELECT COUNT(*) FROM sites s WHERE s.org_id = o.id) sites,
      (SELECT COUNT(*) FROM rooms r WHERE r.org_id = o.id) rooms,
      (SELECT COUNT(*) FROM devices d WHERE d.org_id = o.id) devices,
      (SELECT COUNT(*) FROM devices d WHERE d.org_id = o.id AND d.status = 'offline') offline,
      (SELECT COUNT(*) FROM alerts a WHERE a.org_id = o.id AND a.status != 'resolved') open_alerts,
      (SELECT COUNT(*) FROM alerts a WHERE a.org_id = o.id AND a.status != 'resolved' AND a.severity = 'critical') critical_alerts,
      (SELECT COUNT(*) FROM tickets t WHERE t.org_id = o.id AND t.status NOT IN ('resolved','closed')) open_tickets,
      (SELECT COUNT(*) FROM tickets t WHERE t.org_id = o.id AND t.status NOT IN ('resolved','closed') AND t.sla_due < ${now()}) sla_breached,
      (SELECT COUNT(*) FROM rooms r WHERE r.org_id = o.id AND r.readiness_status = 'ready') rooms_ready,
      (SELECT COUNT(*) FROM support_sessions ss WHERE ss.org_id = o.id AND ss.status = 'waiting') support_waiting
    FROM organizations o ${where} ORDER BY o.name`), 'branding');
  const since = now() - 30 * DAY;
  for (const o of rows) {
    const up = get(`SELECT SUM(online_s) on_s, SUM(sampled_s) s FROM device_daily dd JOIN devices d ON d.id = dd.device_id WHERE d.org_id = ? AND dd.date >= ?`, o.id, dayKey(since));
    o.uptime_30d = up?.s ? Math.round((up.on_s / up.s) * 10000) / 100 : null;
    o.health = o.critical_alerts || o.offline > 2 ? 'critical' : o.open_alerts ? 'warning' : 'healthy';
  }
  return rows;
});
POST('/api/organizations', { role: 'admin' }, (ctx) => {
  if (ctx.user.org_id) throw forbidden();
  required(ctx.body, ['name']);
  const b = ctx.body;
  const id = insert('organizations', { name: b.name, slug: slugify(b.slug || b.name) + '-' + token(2).toLowerCase(), industry: b.industry || null, contact_name: b.contact_name || null,
    contact_email: b.contact_email || null, sla_tier: b.sla_tier || 'standard', branding: b.branding || {}, created_at: now() });
  audit(ctx, 'organization.create', 'organization', id, { name: b.name });
  return get('SELECT * FROM organizations WHERE id = ?', id);
});
PUT('/api/organizations/:id', { role: 'admin' }, (ctx) => {
  const row = get('SELECT * FROM organizations WHERE id = ?', ctx.params.id);
  if (!row) throw notFound('Organization');
  const o = visible(ctx, { ...row, org_id: row.id }, 'Organization');
  const f = pickFields(ctx.body, ['name', 'industry', 'contact_name', 'contact_email', 'sla_tier']);
  if (ctx.body.branding) f.branding = ctx.body.branding;
  update('organizations', o.id, f);
  audit(ctx, 'organization.update', 'organization', o.id, f);
  return parse(get('SELECT * FROM organizations WHERE id = ?', o.id), 'branding');
});
DEL('/api/organizations/:id', { role: 'admin' }, (ctx) => {
  if (ctx.user.org_id) throw forbidden();
  const o = get('SELECT * FROM organizations WHERE id = ?', ctx.params.id);
  if (!o) throw notFound('Organization');
  tx(() => {
    run('DELETE FROM devices WHERE org_id = ?', o.id);
    run('DELETE FROM alerts WHERE org_id = ?', o.id);
    run('DELETE FROM tickets WHERE org_id = ?', o.id);
    run('DELETE FROM users WHERE org_id = ?', o.id);
    run('DELETE FROM organizations WHERE id = ?', o.id);
  });
  sim.load();
  audit(ctx, 'organization.delete', 'organization', o.id, { name: o.name });
  return { ok: true };
});

// ---------- sites & buildings ----------
GET('/api/sites', (ctx) => {
  const of = orgFilter(ctx, 's.org_id');
  const sites = all(`SELECT s.*, o.name org_name,
      (SELECT COUNT(*) FROM rooms r WHERE r.site_id = s.id) rooms,
      (SELECT COUNT(*) FROM devices d WHERE d.site_id = s.id) devices,
      (SELECT COUNT(*) FROM devices d WHERE d.site_id = s.id AND d.status = 'offline') offline,
      (SELECT COUNT(*) FROM alerts a JOIN rooms r ON r.id = a.room_id WHERE r.site_id = s.id AND a.status != 'resolved') open_alerts,
      (SELECT COUNT(*) FROM rooms r WHERE r.site_id = s.id AND r.readiness_status = 'ready') rooms_ready,
      (SELECT COUNT(*) FROM rooms r WHERE r.site_id = s.id AND r.occupied = 1) rooms_in_use
    FROM sites s JOIN organizations o ON o.id = s.org_id WHERE 1=1 ${of.sql} ORDER BY o.name, s.name`, ...of.params);
  const buildings = all(`SELECT b.*, (SELECT COUNT(*) FROM rooms r WHERE r.building_id = b.id) rooms FROM buildings b ORDER BY b.name`);
  for (const s of sites) s.buildings = buildings.filter((b) => b.site_id === s.id);
  return sites;
});
POST('/api/sites', { role: 'manager' }, (ctx) => {
  required(ctx.body, ['name']);
  const orgId = orgIdForCreate(ctx, ctx.body.org_id);
  if (!orgId) throw bad('Select an organization');
  const f = pickFields(ctx.body, ['name', 'address', 'city', 'country', 'timezone', 'lat', 'lng']);
  const id = insert('sites', { ...f, org_id: orgId, created_at: now() });
  audit(ctx, 'site.create', 'site', id, { name: f.name });
  return get('SELECT * FROM sites WHERE id = ?', id);
});
PUT('/api/sites/:id', { role: 'manager' }, (ctx) => {
  const s = visible(ctx, get('SELECT * FROM sites WHERE id = ?', ctx.params.id), 'Site');
  update('sites', s.id, pickFields(ctx.body, ['name', 'address', 'city', 'country', 'timezone', 'lat', 'lng']));
  audit(ctx, 'site.update', 'site', s.id);
  return get('SELECT * FROM sites WHERE id = ?', s.id);
});
DEL('/api/sites/:id', { role: 'admin' }, (ctx) => {
  const s = visible(ctx, get('SELECT * FROM sites WHERE id = ?', ctx.params.id), 'Site');
  if (get('SELECT COUNT(*) n FROM rooms WHERE site_id = ?', s.id).n) throw bad('Remove the rooms in this site first');
  run('DELETE FROM sites WHERE id = ?', s.id);
  audit(ctx, 'site.delete', 'site', s.id, { name: s.name });
  return { ok: true };
});
POST('/api/buildings', { role: 'manager' }, (ctx) => {
  required(ctx.body, ['name', 'site_id']);
  const s = visible(ctx, get('SELECT * FROM sites WHERE id = ?', ctx.body.site_id), 'Site');
  const id = insert('buildings', { site_id: s.id, org_id: s.org_id, name: ctx.body.name, floors: int(ctx.body.floors, 1), created_at: now() });
  audit(ctx, 'building.create', 'building', id, { name: ctx.body.name });
  return get('SELECT * FROM buildings WHERE id = ?', id);
});
PUT('/api/buildings/:id', { role: 'manager' }, (ctx) => {
  const b = visible(ctx, get('SELECT * FROM buildings WHERE id = ?', ctx.params.id), 'Building');
  update('buildings', b.id, { name: ctx.body.name ?? b.name, floors: int(ctx.body.floors, b.floors) });
  return get('SELECT * FROM buildings WHERE id = ?', b.id);
});
DEL('/api/buildings/:id', { role: 'admin' }, (ctx) => {
  const b = visible(ctx, get('SELECT * FROM buildings WHERE id = ?', ctx.params.id), 'Building');
  if (get('SELECT COUNT(*) n FROM rooms WHERE building_id = ?', b.id).n) throw bad('Remove the rooms in this building first');
  run('DELETE FROM buildings WHERE id = ?', b.id);
  return { ok: true };
});

// ---------- gateways ----------
GET('/api/gateways', (ctx) => {
  const of = orgFilter(ctx, 'g.org_id');
  return all(`SELECT g.*, s.name site_name, o.name org_name, (SELECT COUNT(*) FROM devices d WHERE d.gateway_id = g.id) devices
              FROM gateways g LEFT JOIN sites s ON s.id = g.site_id LEFT JOIN organizations o ON o.id = g.org_id WHERE 1=1 ${of.sql} ORDER BY o.name, g.name`, ...of.params);
});
POST('/api/gateways', { role: 'manager' }, (ctx) => {
  required(ctx.body, ['name', 'site_id']);
  const s = visible(ctx, get('SELECT * FROM sites WHERE id = ?', ctx.body.site_id), 'Site');
  const id = insert('gateways', { site_id: s.id, org_id: s.org_id, name: ctx.body.name, hostname: ctx.body.hostname || null, ip: ctx.body.ip || null,
    version: '4.3.0', status: 'online', cpu: 5, memory: 30, uptime_s: 0, last_seen: now(), created_at: now() });
  audit(ctx, 'gateway.create', 'gateway', id);
  return { id, enrollment_key: token(18) };
});
POST('/api/gateways/:id/restart', { role: 'technician' }, (ctx) => {
  const g = visible(ctx, get('SELECT * FROM gateways WHERE id = ?', ctx.params.id), 'Gateway');
  restartGateway(g.id);
  audit(ctx, 'gateway.restart', 'gateway', g.id);
  return { ok: true, message: `${g.name} restarting` };
});
DEL('/api/gateways/:id', { role: 'admin' }, (ctx) => {
  const g = visible(ctx, get('SELECT * FROM gateways WHERE id = ?', ctx.params.id), 'Gateway');
  run('UPDATE devices SET gateway_id = NULL WHERE gateway_id = ?', g.id);
  run('DELETE FROM gateways WHERE id = ?', g.id);
  return { ok: true };
});

// ---------- rooms ----------
function roomHealth(r) {
  if (r.offline_count > 0 || r.critical_alerts > 0 || r.readiness_status === 'not_ready') return 'critical';
  if (r.open_alerts > 0 || r.readiness_status === 'degraded') return 'warning';
  return 'healthy';
}
const ROOM_SELECT = `SELECT r.*, s.name site_name, b.name building_name, o.name org_name,
  (SELECT COUNT(*) FROM devices d WHERE d.room_id = r.id) device_count,
  (SELECT COUNT(*) FROM devices d WHERE d.room_id = r.id AND d.status = 'offline') offline_count,
  (SELECT COUNT(*) FROM devices d WHERE d.room_id = r.id AND d.power = 'on' AND d.category IN ('display','projector')) displays_on,
  (SELECT COUNT(*) FROM alerts a WHERE a.room_id = r.id AND a.status != 'resolved') open_alerts,
  (SELECT COUNT(*) FROM alerts a WHERE a.room_id = r.id AND a.status != 'resolved' AND a.severity = 'critical') critical_alerts
  FROM rooms r JOIN sites s ON s.id = r.site_id JOIN buildings b ON b.id = r.building_id JOIN organizations o ON o.id = r.org_id`;

GET('/api/rooms', (ctx) => {
  const of = orgFilter(ctx, 'r.org_id');
  let sql = `${ROOM_SELECT} WHERE 1=1 ${of.sql}`;
  const p = [...of.params];
  const q = ctx.query;
  if (q.site_id) { sql += ' AND r.site_id = ?'; p.push(int(q.site_id)); }
  if (q.building_id) { sql += ' AND r.building_id = ?'; p.push(int(q.building_id)); }
  if (q.type) { sql += ' AND r.type = ?'; p.push(q.type); }
  if (q.q) { sql += ' AND r.name LIKE ?'; p.push(`%${q.q}%`); }
  sql += ' ORDER BY o.name, s.name, b.name, r.floor, r.name';
  const rooms = parse(all(sql, ...p), 'tags', 'panel_layout');
  const t = now();
  const next = all(`SELECT room_id, MIN(start_at) start_at FROM bookings WHERE start_at > ? AND status = 'scheduled' GROUP BY room_id`, t);
  const nextMap = new Map(next.map((n) => [n.room_id, n.start_at]));
  const current = all(`SELECT room_id, title, organizer, end_at, no_show FROM bookings WHERE start_at <= ? AND end_at > ? AND status = 'in_progress'`, t, t);
  const curMap = new Map(current.map((c) => [c.room_id, c]));
  for (const r of rooms) {
    r.health = roomHealth(r);
    r.next_booking_at = nextMap.get(r.id) || null;
    r.current_booking = curMap.get(r.id) || null;
    delete r.panel_token;
    const live = sim.rooms.get(r.id);
    if (live) { r.occupied = live.occupied ? 1 : 0; r.people_count = live.people_count; r.in_call = !!live.inCall; }
  }
  if (q.health) return rooms.filter((r) => r.health === q.health);
  return rooms;
});

GET('/api/rooms/:id', (ctx) => {
  const r = visible(ctx, parse(get(`${ROOM_SELECT} WHERE r.id = ?`, ctx.params.id), 'tags', 'panel_layout'), 'Room');
  r.health = roomHealth(r);
  const live = sim.rooms.get(r.id);
  if (live) { r.occupied = live.occupied ? 1 : 0; r.people_count = live.people_count; r.in_call = !!live.inCall; }
  const devices = parse(all(`SELECT d.*, (SELECT COUNT(*) FROM alerts a WHERE a.device_id = d.id AND a.status != 'resolved') open_alerts FROM devices d WHERE d.room_id = ? ORDER BY d.category, d.name`, r.id), 'state', 'config');
  for (const d of devices) { delete d.config; const l = sim.live(d.id); if (l) Object.assign(d, l); }
  const t = now();
  const bookings = all(`SELECT * FROM bookings WHERE room_id = ? AND end_at > ? AND start_at < ? ORDER BY start_at`, r.id, startOfDay(t), startOfDay(t) + 2 * DAY);
  const alerts = all(`SELECT a.*, d.name device_name FROM alerts a LEFT JOIN devices d ON d.id = a.device_id WHERE a.room_id = ? ORDER BY a.status = 'resolved', a.created_at DESC LIMIT 30`, r.id);
  const readiness = parse(get('SELECT * FROM readiness_results WHERE room_id = ? ORDER BY run_at DESC LIMIT 1', r.id), 'checks');
  const readinessHistory = all('SELECT id, status, score, trigger, run_at FROM readiness_results WHERE room_id = ? ORDER BY run_at DESC LIMIT 30', r.id);
  const events = all('SELECT e.*, d.name device_name FROM device_events e LEFT JOIN devices d ON d.id = e.device_id WHERE e.room_id = ? ORDER BY e.ts DESC LIMIT 40', r.id);
  const tickets = all(`SELECT id, number, title, status, priority, created_at FROM tickets WHERE room_id = ? ORDER BY created_at DESC LIMIT 15`, r.id);
  const usage = all(`SELECT * FROM room_daily WHERE room_id = ? AND date >= ? ORDER BY date`, r.id, dayKey(t - 30 * DAY));
  const canSeeToken = ['manager', 'admin'].includes(ctx.user.role);
  if (!canSeeToken) delete r.panel_token;
  return { ...r, devices, bookings, alerts, readiness, readiness_history: readinessHistory, events, tickets, usage };
});

POST('/api/rooms', { role: 'manager' }, (ctx) => {
  const b = ctx.body;
  required(b, ['name', 'building_id']);
  const bld = visible(ctx, get('SELECT * FROM buildings WHERE id = ?', b.building_id), 'Building');
  const id = insert('rooms', { org_id: bld.org_id, site_id: bld.site_id, building_id: bld.id, name: b.name, floor: int(b.floor, 1), type: b.type || 'conference',
    capacity: int(b.capacity, 8), platform: b.platform || 'None', panel_token: token(12), panel_layout: {}, tags: b.tags || [], notes: b.notes || null, created_at: now() });
  sim.reloadRoom(id);
  audit(ctx, 'room.create', 'room', id, { name: b.name });
  return get('SELECT * FROM rooms WHERE id = ?', id);
});
PUT('/api/rooms/:id', { role: 'manager' }, (ctx) => {
  const r = visible(ctx, get('SELECT * FROM rooms WHERE id = ?', ctx.params.id), 'Room');
  const f = pickFields(ctx.body, ['name', 'floor', 'type', 'capacity', 'platform', 'notes']);
  if (ctx.body.tags) f.tags = ctx.body.tags;
  if (ctx.body.building_id && int(ctx.body.building_id) !== r.building_id) {
    const bld = visible(ctx, get('SELECT * FROM buildings WHERE id = ?', ctx.body.building_id), 'Building');
    Object.assign(f, { building_id: bld.id, site_id: bld.site_id, org_id: bld.org_id });
    run('UPDATE devices SET site_id = ?, org_id = ? WHERE room_id = ?', bld.site_id, bld.org_id, r.id);
  }
  update('rooms', r.id, f);
  sim.reloadRoom(r.id);
  for (const d of all('SELECT id FROM devices WHERE room_id = ?', r.id)) sim.reloadDevice(d.id);
  audit(ctx, 'room.update', 'room', r.id, f);
  return get('SELECT * FROM rooms WHERE id = ?', r.id);
});
DEL('/api/rooms/:id', { role: 'admin' }, (ctx) => {
  const r = visible(ctx, get('SELECT * FROM rooms WHERE id = ?', ctx.params.id), 'Room');
  const devs = all('SELECT id FROM devices WHERE room_id = ?', r.id);
  if (devs.length && ctx.query.force !== '1') throw bad(`Room has ${devs.length} device(s). Move or delete them first, or pass force=1.`);
  tx(() => {
    run('DELETE FROM devices WHERE room_id = ?', r.id);
    run('DELETE FROM rooms WHERE id = ?', r.id);
  });
  devs.forEach((d) => sim.removeDevice(d.id));
  sim.rooms.delete(r.id);
  audit(ctx, 'room.delete', 'room', r.id, { name: r.name });
  return { ok: true };
});

POST('/api/rooms/:id/power', { role: 'technician' }, (ctx) => {
  const r = visible(ctx, get('SELECT * FROM rooms WHERE id = ?', ctx.params.id), 'Room');
  const on = ctx.body.state !== 'off';
  const results = sim.roomPower(r.id, on, ctx.user.name);
  audit(ctx, on ? 'room.power_on' : 'room.power_off', 'room', r.id);
  return { ok: true, results };
});
POST('/api/rooms/:id/readiness', { role: 'technician' }, (ctx) => {
  const r = visible(ctx, get('SELECT * FROM rooms WHERE id = ?', ctx.params.id), 'Room');
  const result = runRoom(r.id, { trigger: 'manual', actor: ctx.user.name });
  audit(ctx, 'readiness.run', 'room', r.id, { score: result.score });
  return result;
});
PUT('/api/rooms/:id/panel', { role: 'manager' }, (ctx) => {
  const r = visible(ctx, get('SELECT * FROM rooms WHERE id = ?', ctx.params.id), 'Room');
  update('rooms', r.id, { panel_layout: ctx.body.layout || {} });
  audit(ctx, 'room.panel_update', 'room', r.id);
  return { ok: true };
});
POST('/api/rooms/:id/panel/token', { role: 'manager' }, (ctx) => {
  const r = visible(ctx, get('SELECT * FROM rooms WHERE id = ?', ctx.params.id), 'Room');
  const tok = token(12);
  update('rooms', r.id, { panel_token: tok });
  audit(ctx, 'room.panel_token_rotate', 'room', r.id);
  return { panel_token: tok };
});

// ---------- bookings ----------
GET('/api/bookings', (ctx) => {
  const of = orgFilter(ctx, 'b.org_id');
  const from = int(ctx.query.from, startOfDay(now()));
  const to = int(ctx.query.to, from + DAY);
  let sql = `SELECT b.*, r.name room_name, r.type room_type, r.capacity, r.readiness_status FROM bookings b JOIN rooms r ON r.id = b.room_id
             WHERE b.end_at > ? AND b.start_at < ? ${of.sql}`;
  const p = [from, to, ...of.params];
  if (ctx.query.room_id) { sql += ' AND b.room_id = ?'; p.push(int(ctx.query.room_id)); }
  if (ctx.query.site_id) { sql += ' AND r.site_id = ?'; p.push(int(ctx.query.site_id)); }
  return all(sql + ' ORDER BY b.start_at LIMIT 2000', ...p);
});
POST('/api/bookings', { role: 'technician' }, (ctx) => {
  const b = ctx.body;
  required(b, ['room_id', 'title', 'start_at', 'end_at']);
  const r = visible(ctx, get('SELECT * FROM rooms WHERE id = ?', b.room_id), 'Room');
  const s = int(b.start_at); const e = int(b.end_at);
  if (!(e > s)) throw bad('End must be after start');
  const clash = get(`SELECT id, title FROM bookings WHERE room_id = ? AND status IN ('scheduled','in_progress') AND start_at < ? AND end_at > ?`, r.id, e, s);
  if (clash) throw bad(`Conflicts with "${clash.title}"`);
  const id = insert('bookings', { room_id: r.id, org_id: r.org_id, title: b.title, organizer: b.organizer || ctx.user.name, attendees: int(b.attendees, 2),
    start_at: s, end_at: e, source: 'RoomOps', no_show: 0, status: 'scheduled', created_at: now() });
  sim.refreshBookings();
  broadcast('booking', { id, room_id: r.id, created: true }, r.org_id);
  audit(ctx, 'booking.create', 'booking', id, { room: r.name, title: b.title });
  return get('SELECT * FROM bookings WHERE id = ?', id);
});
PUT('/api/bookings/:id', { role: 'technician' }, (ctx) => {
  const bk = visible(ctx, get('SELECT * FROM bookings WHERE id = ?', ctx.params.id), 'Booking');
  const f = pickFields(ctx.body, ['title', 'organizer', 'attendees', 'start_at', 'end_at', 'status']);
  if (f.status && !['scheduled', 'cancelled'].includes(f.status)) throw bad('Status can be scheduled or cancelled');
  update('bookings', bk.id, f);
  sim.refreshBookings();
  broadcast('booking', { id: bk.id, room_id: bk.room_id }, bk.org_id);
  return get('SELECT * FROM bookings WHERE id = ?', bk.id);
});
DEL('/api/bookings/:id', { role: 'technician' }, (ctx) => {
  const bk = visible(ctx, get('SELECT * FROM bookings WHERE id = ?', ctx.params.id), 'Booking');
  update('bookings', bk.id, { status: 'cancelled' });
  sim.refreshBookings();
  broadcast('booking', { id: bk.id, room_id: bk.room_id }, bk.org_id);
  return { ok: true };
});

// ---------- room control panel (token-authenticated, for touch panels / tablets / kiosks) ----------
function panelRoom(tok) {
  const r = tok ? get('SELECT * FROM rooms WHERE panel_token = ?', tok) : null;
  if (!r) throw notFound('Panel');
  return parse(r, 'panel_layout');
}
GET('/api/panel/:token', { auth: false }, (ctx) => {
  const r = panelRoom(ctx.params.token);
  const org = parse(get('SELECT name, branding FROM organizations WHERE id = ?', r.org_id), 'branding');
  const live = sim.rooms.get(r.id) || {};
  const devices = [...sim.devices.values()].filter((d) => d.room_id === r.id).map((d) => ({
    id: d.id, name: d.name, category: d.category, status: d.status, power: d.power,
    state: pickPanelState(d), commands: commandsFor(d.category, d.driver).filter((c) => !c.danger).map((c) => ({ name: c.name, label: c.label, params: c.params })),
  }));
  const t = now();
  const bookings = all(`SELECT id, title, organizer, start_at, end_at, status, no_show FROM bookings WHERE room_id = ? AND end_at > ? AND start_at < ? AND status != 'cancelled' ORDER BY start_at LIMIT 8`, r.id, t, startOfDay(t) + DAY);
  const session = get(`SELECT id, status, tech_name FROM support_sessions WHERE room_id = ? AND status IN ('waiting','active') ORDER BY created_at DESC LIMIT 1`, r.id);
  return {
    room: { id: r.id, name: r.name, type: r.type, capacity: r.capacity, platform: r.platform, occupied: !!live.occupied, in_call: !!live.inCall, people_count: live.people_count || 0, readiness_status: r.readiness_status },
    layout: r.panel_layout || {}, branding: { org: org?.name, accent: org?.branding?.accent, product_name: org?.branding?.product_name },
    devices, bookings, support: session || null,
  };
});
function pickPanelState(d) {
  const s = d.state || {};
  const keep = ['input', 'volume', 'mute', 'master_volume', 'preset', 'privacy', 'call_status', 'registered', 'mic_mute', 'scene', 'level', 'position', 'sharing', 'room_code', 'signal'];
  return Object.fromEntries(keep.filter((k) => s[k] !== undefined).map((k) => [k, s[k]]));
}
POST('/api/panel/:token/command', { auth: false }, (ctx) => {
  const r = panelRoom(ctx.params.token);
  const { device_id, command, params } = ctx.body;
  const dev = sim.devices.get(int(device_id));
  if (!dev || dev.room_id !== r.id) throw notFound('Device');
  const def = commandsFor(dev.category, dev.driver).find((c) => c.name === command);
  if (!def || def.danger) throw forbidden('Command not available from panel');
  try { return sim.command(dev.id, command, params || {}, `${r.name} panel`); } catch (e) { throw bad(e.message); }
});
POST('/api/panel/:token/power', { auth: false }, (ctx) => {
  const r = panelRoom(ctx.params.token);
  return { ok: true, results: sim.roomPower(r.id, ctx.body.state !== 'off', `${r.name} panel`) };
});
POST('/api/panel/:token/help', { auth: false }, (ctx) => {
  const r = panelRoom(ctx.params.token);
  const existing = get(`SELECT * FROM support_sessions WHERE room_id = ? AND status IN ('waiting','active')`, r.id);
  if (existing) return existing;
  const t = now();
  const issue = String(ctx.body.issue || 'Help requested from room panel').slice(0, 500);
  const id = insert('support_sessions', { org_id: r.org_id, room_id: r.id, status: 'waiting', issue, requester: `${r.name} panel`, created_at: t });
  insert('support_messages', { session_id: id, sender: 'user', name: 'Room user', body: issue, created_at: t });
  insert('support_messages', { session_id: id, sender: 'system', name: 'RoomOps', body: 'A technician has been notified and will join shortly.', created_at: t + 1 });
  const session = get('SELECT * FROM support_sessions WHERE id = ?', id);
  broadcast('support', { ...session, room_name: r.name, created: true }, r.org_id);
  emit('support.requested', { session, room: get('SELECT id, org_id, site_id, building_id, name, type FROM rooms WHERE id = ?', r.id) });
  return session;
});
GET('/api/panel/:token/support/:sid', { auth: false }, (ctx) => {
  const r = panelRoom(ctx.params.token);
  const s = get('SELECT * FROM support_sessions WHERE id = ? AND room_id = ?', ctx.params.sid, r.id);
  if (!s) throw notFound('Session');
  return { ...s, messages: all('SELECT * FROM support_messages WHERE session_id = ? ORDER BY created_at', s.id) };
});
POST('/api/panel/:token/support/:sid/messages', { auth: false }, (ctx) => {
  const r = panelRoom(ctx.params.token);
  const s = get('SELECT * FROM support_sessions WHERE id = ? AND room_id = ?', ctx.params.sid, r.id);
  if (!s || s.status === 'closed') throw notFound('Session');
  const body = String(ctx.body.body || '').trim().slice(0, 1000);
  if (!body) throw bad('Message is empty');
  const id = insert('support_messages', { session_id: s.id, sender: 'user', name: 'Room user', body, created_at: now() });
  broadcast('support_message', { session_id: s.id, id, sender: 'user', name: 'Room user', body, created_at: now() }, r.org_id);
  return { ok: true };
});
