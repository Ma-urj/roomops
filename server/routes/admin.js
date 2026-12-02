// Auth, current user, users & roles, API keys, audit, settings, integrations, documents,
// notifications, dashboards, search and the live event stream.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { all, get, run, insert, update, parse, allSettings, setSetting, UPLOAD_DIR } from '../lib/db.js';
import { GET, POST, PUT, PATCH, DEL, bad, notFound, forbidden, HttpError, openStream, clientCount, mimeFor } from '../lib/http.js';
import { verifyPassword, hashPassword, createSession, destroySession, sessionCookie, SESSION_COOKIE, publicUser, audit, createApiKey } from '../lib/auth.js';
import { INTEGRATION_TYPES, SECRET_FIELDS, maskConfig, testIntegration } from '../engine/notify.js';
import { now, HOUR } from '../lib/util.js';
import { int, required, visible, orgFilter, pickFields } from './common.js';

// ---------- auth ----------
const loginAttempts = new Map();
POST('/api/auth/login', { auth: false }, (ctx) => {
  const { email, password } = ctx.body;
  required(ctx.body, ['email', 'password']);
  const key = `${ctx.ip}:${String(email).toLowerCase()}`;
  const att = loginAttempts.get(key) || { n: 0, until: 0 };
  if (att.until > now()) throw new HttpError(429, 'Too many attempts — try again in a minute');
  const u = get('SELECT * FROM users WHERE email = ? AND active = 1', String(email).trim());
  if (!u || !verifyPassword(password, u.password_hash)) {
    att.n++;
    if (att.n >= 5) { att.until = now() + 60_000; att.n = 0; }
    loginAttempts.set(key, att);
    throw new HttpError(401, 'Invalid email or password');
  }
  loginAttempts.delete(key);
  const tok = createSession(u.id, ctx.req);
  ctx.res.setHeader('Set-Cookie', sessionCookie(tok));
  audit({ user: publicUser(u), ip: ctx.ip, org: u.org_id }, 'user.login', 'user', u.id);
  return { user: publicUser(u) };
});

POST('/api/auth/logout', { auth: false }, (ctx) => {
  destroySession(ctx.cookies[SESSION_COOKIE]);
  ctx.res.setHeader('Set-Cookie', sessionCookie('', 0));
  return { ok: true };
});

GET('/api/me', (ctx) => {
  const u = ctx.user;
  const orgs = u.org_id ? all('SELECT id, name, slug, industry, branding FROM organizations WHERE id = ?', u.org_id) : all('SELECT id, name, slug, industry, branding FROM organizations ORDER BY name');
  parse(orgs, 'branding');
  const s = allSettings();
  const lastRead = get('SELECT notif_read_at FROM users WHERE id = ?', u.id)?.notif_read_at || 0;
  const of = orgFilter(ctx, 'org_id', true);
  const unread = get(`SELECT COUNT(*) n FROM notifications WHERE created_at > ? ${of.sql}`, lastRead, ...of.params).n;
  const myOrg = u.org_id ? orgs[0] : null;
  return {
    user: u, orgs, scope: ctx.org, unread,
    branding: {
      product_name: myOrg?.branding?.product_name || s.product_name || 'RoomOps',
      accent: myOrg?.branding?.accent || s.accent || '#5b6cff',
      support_email: s.support_email,
    },
    settings: { currency: s.currency, energy_cost_kwh: s.energy_cost_kwh, business_hours: s.business_hours },
    ai_enabled: !!process.env.ANTHROPIC_API_KEY,
  };
});

PUT('/api/me', { role: 'viewer' }, (ctx) => {
  const b = ctx.body;
  const fields = pickFields(b, ['name', 'phone', 'title']);
  if (b.preferences) fields.preferences = b.preferences;
  if (b.new_password) {
    if (!verifyPassword(b.current_password || '', get('SELECT password_hash FROM users WHERE id = ?', ctx.user.id).password_hash)) throw bad('Current password is incorrect');
    if (String(b.new_password).length < 8) throw bad('New password must be at least 8 characters');
    fields.password_hash = hashPassword(b.new_password);
    audit(ctx, 'user.password_change', 'user', ctx.user.id);
  }
  update('users', ctx.user.id, fields);
  return publicUser(get('SELECT * FROM users WHERE id = ?', ctx.user.id));
});

// ---------- notifications ----------
GET('/api/notifications', (ctx) => {
  const of = orgFilter(ctx, 'org_id', true);
  const items = all(`SELECT * FROM notifications WHERE 1=1 ${of.sql} ORDER BY created_at DESC LIMIT 40`, ...of.params);
  const lastRead = get('SELECT notif_read_at FROM users WHERE id = ?', ctx.user.id)?.notif_read_at || 0;
  return { items, last_read: lastRead };
});
POST('/api/notifications/read', { role: 'viewer' }, (ctx) => {
  run('UPDATE users SET notif_read_at = ? WHERE id = ?', now(), ctx.user.id);
  return { ok: true };
});

// ---------- users ----------
GET('/api/users', { role: 'viewer' }, (ctx) => {
  const of = ctx.user.org_id ? { sql: ' AND u.org_id = ?', params: [ctx.user.org_id] } : (ctx.org ? { sql: ' AND (u.org_id = ? OR u.org_id IS NULL)', params: [ctx.org] } : { sql: '', params: [] });
  return all(`SELECT u.id, u.org_id, u.name, u.email, u.role, u.active, u.title, u.phone, u.last_login, u.created_at, o.name org_name
              FROM users u LEFT JOIN organizations o ON o.id = u.org_id WHERE 1=1 ${of.sql} ORDER BY u.name`, ...of.params);
});
POST('/api/users', { role: 'admin' }, (ctx) => {
  const b = ctx.body;
  required(b, ['name', 'email', 'role', 'password']);
  if (!['viewer', 'technician', 'manager', 'admin'].includes(b.role)) throw bad('Invalid role');
  if (String(b.password).length < 8) throw bad('Password must be at least 8 characters');
  if (get('SELECT id FROM users WHERE email = ?', b.email)) throw bad('A user with that email already exists');
  const orgId = ctx.user.org_id || (b.org_id ? int(b.org_id) : null);
  const id = insert('users', { org_id: orgId, name: b.name, email: String(b.email).trim(), role: b.role, title: b.title || null, phone: b.phone || null,
    password_hash: hashPassword(b.password), active: 1, preferences: {}, created_at: now() });
  audit(ctx, 'user.create', 'user', id, { email: b.email, role: b.role });
  return get('SELECT id, org_id, name, email, role, active, title FROM users WHERE id = ?', id);
});
PUT('/api/users/:id', { role: 'admin' }, (ctx) => {
  const u = visible(ctx, get('SELECT * FROM users WHERE id = ?', ctx.params.id), 'User');
  const b = ctx.body;
  const fields = pickFields(b, ['name', 'email', 'role', 'title', 'phone']);
  if (b.active !== undefined) fields.active = b.active ? 1 : 0;
  if (b.org_id !== undefined && !ctx.user.org_id) fields.org_id = b.org_id ? int(b.org_id) : null;
  if (fields.role && !['viewer', 'technician', 'manager', 'admin'].includes(fields.role)) throw bad('Invalid role');
  if (u.id === ctx.user.id && (fields.active === 0 || (fields.role && fields.role !== 'admin'))) throw bad('You cannot demote or deactivate yourself');
  if (b.password) { if (String(b.password).length < 8) throw bad('Password must be at least 8 characters'); fields.password_hash = hashPassword(b.password); }
  update('users', u.id, fields);
  if (fields.active === 0) run('DELETE FROM sessions WHERE user_id = ?', u.id);
  audit(ctx, 'user.update', 'user', u.id, { ...fields, password_hash: fields.password_hash ? '(changed)' : undefined });
  return get('SELECT id, org_id, name, email, role, active, title FROM users WHERE id = ?', u.id);
});
DEL('/api/users/:id', { role: 'admin' }, (ctx) => {
  const u = visible(ctx, get('SELECT * FROM users WHERE id = ?', ctx.params.id), 'User');
  if (u.id === ctx.user.id) throw bad('You cannot delete yourself');
  run('DELETE FROM users WHERE id = ?', u.id);
  audit(ctx, 'user.delete', 'user', u.id, { email: u.email });
  return { ok: true };
});

// ---------- API keys ----------
GET('/api/api-keys', { role: 'manager' }, (ctx) => {
  const where = ctx.user.role === 'admin' && !ctx.user.org_id ? '' : ' WHERE k.user_id = ' + Number(ctx.user.id);
  return all(`SELECT k.id, k.name, k.prefix, k.last_used_at, k.created_at, u.name user_name FROM api_keys k JOIN users u ON u.id = k.user_id ${where} ORDER BY k.created_at DESC`);
});
POST('/api/api-keys', { role: 'manager' }, (ctx) => {
  required(ctx.body, ['name']);
  const k = createApiKey(ctx.user.id, ctx.body.name);
  audit(ctx, 'api_key.create', 'api_key', k.id, { name: ctx.body.name });
  return k;
});
DEL('/api/api-keys/:id', { role: 'manager' }, (ctx) => {
  const k = get('SELECT * FROM api_keys WHERE id = ?', ctx.params.id);
  if (!k) throw notFound('API key');
  if (k.user_id !== ctx.user.id && ctx.user.role !== 'admin') throw forbidden();
  run('DELETE FROM api_keys WHERE id = ?', k.id);
  audit(ctx, 'api_key.revoke', 'api_key', k.id);
  return { ok: true };
});

// ---------- audit ----------
GET('/api/audit', { role: 'manager' }, (ctx) => {
  const of = orgFilter(ctx, 'org_id', true);
  let sql = `SELECT * FROM audit_log WHERE 1=1 ${of.sql}`;
  const p = [...of.params];
  if (ctx.query.q) { sql += ' AND (action LIKE ? OR actor LIKE ? OR details LIKE ?)'; const q = `%${ctx.query.q}%`; p.push(q, q, q); }
  if (ctx.query.entity_type) { sql += ' AND entity_type = ?'; p.push(ctx.query.entity_type); }
  sql += ' ORDER BY ts DESC LIMIT ? OFFSET ?';
  p.push(Math.min(int(ctx.query.limit, 100), 500), int(ctx.query.offset, 0));
  return all(sql, ...p);
});

// ---------- settings ----------
const EDITABLE_SETTINGS = ['product_name', 'accent', 'support_email', 'energy_cost_kwh', 'co2_kg_per_kwh', 'currency', 'business_hours', 'sla_hours', 'sim_fault_rate', 'labor_rate', 'truck_roll_cost', 'auto_release_no_shows'];
GET('/api/settings', (ctx) => {
  const s = allSettings();
  return Object.fromEntries(Object.entries(s).filter(([k]) => EDITABLE_SETTINGS.includes(k) || k === 'automation_since'));
});
PUT('/api/settings', { role: 'admin' }, (ctx) => {
  if (ctx.user.org_id) throw forbidden('Platform settings are managed by your service provider');
  for (const [k, v] of Object.entries(ctx.body)) {
    if (!EDITABLE_SETTINGS.includes(k)) continue;
    setSetting(k, v);
  }
  audit(ctx, 'settings.update', 'settings', null, Object.keys(ctx.body));
  return allSettings();
});

// ---------- integrations ----------
GET('/api/integrations/types', () => INTEGRATION_TYPES);
GET('/api/integrations', { role: 'viewer' }, (ctx) => {
  const of = orgFilter(ctx, 'org_id', true);
  return parse(all(`SELECT * FROM integrations WHERE 1=1 ${of.sql} ORDER BY type`, ...of.params), 'config').map((i) => ({ ...i, config: maskConfig(i.config) }));
});
POST('/api/integrations', { role: 'admin' }, (ctx) => {
  const b = ctx.body;
  required(b, ['type', 'name']);
  if (!INTEGRATION_TYPES[b.type]) throw bad('Unknown integration type');
  const id = insert('integrations', { org_id: ctx.user.org_id || (b.org_id ? int(b.org_id) : null), type: b.type, name: b.name, enabled: b.enabled ? 1 : 0, config: b.config || {}, created_at: now() });
  audit(ctx, 'integration.create', 'integration', id, { type: b.type });
  return { id };
});
PUT('/api/integrations/:id', { role: 'admin' }, (ctx) => {
  const i = visible(ctx, parse(get('SELECT * FROM integrations WHERE id = ?', ctx.params.id), 'config'), 'Integration');
  const b = ctx.body;
  const cfg = { ...(i.config || {}) };
  for (const [k, v] of Object.entries(b.config || {})) {
    if (SECRET_FIELDS.includes(k) && v === '••••••••') continue;
    cfg[k] = v;
  }
  update('integrations', i.id, { name: b.name ?? i.name, enabled: b.enabled !== undefined ? (b.enabled ? 1 : 0) : i.enabled, config: cfg });
  audit(ctx, 'integration.update', 'integration', i.id, { enabled: b.enabled });
  return { ok: true };
});
DEL('/api/integrations/:id', { role: 'admin' }, (ctx) => {
  const i = visible(ctx, get('SELECT * FROM integrations WHERE id = ?', ctx.params.id), 'Integration');
  run('DELETE FROM integrations WHERE id = ?', i.id);
  audit(ctx, 'integration.delete', 'integration', i.id);
  return { ok: true };
});
POST('/api/integrations/:id/test', { role: 'manager' }, async (ctx) => {
  const i = visible(ctx, parse(get('SELECT * FROM integrations WHERE id = ?', ctx.params.id), 'config'), 'Integration');
  return testIntegration(i);
});
GET('/api/outbox', { role: 'manager' }, (ctx) => {
  const of = orgFilter(ctx, 'org_id', true);
  return all(`SELECT * FROM outbox WHERE 1=1 ${of.sql} ORDER BY created_at DESC LIMIT 100`, ...of.params);
});

// ---------- documents ----------
const ENTITY_TABLE = { room: 'rooms', device: 'devices', site: 'sites', ticket: 'tickets' };
GET('/api/documents', (ctx) => {
  const { entity_type, entity_id } = ctx.query;
  const of = orgFilter(ctx);
  let sql = `SELECT * FROM documents WHERE 1=1 ${of.sql}`;
  const p = [...of.params];
  if (entity_type) { sql += ' AND entity_type = ? AND entity_id = ?'; p.push(entity_type, int(entity_id)); }
  return all(sql + ' ORDER BY created_at DESC LIMIT 200', ...p);
});
POST('/api/documents', { role: 'technician' }, (ctx) => {
  const b = ctx.body;
  required(b, ['entity_type', 'entity_id', 'name', 'data']);
  const table = ENTITY_TABLE[b.entity_type];
  if (!table) throw bad('Invalid entity type');
  const ent = visible(ctx, get(`SELECT * FROM ${table} WHERE id = ?`, b.entity_id), 'Entity');
  const buf = Buffer.from(String(b.data).replace(/^data:[^,]*,/, ''), 'base64');
  if (buf.length > 15 * 1024 * 1024) throw bad('File too large (max 15 MB)');
  const ext = path.extname(b.name).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 8);
  const stored = crypto.randomBytes(12).toString('hex') + ext;
  fs.writeFileSync(path.join(UPLOAD_DIR, stored), buf);
  const id = insert('documents', { org_id: ent.org_id ?? null, entity_type: b.entity_type, entity_id: int(b.entity_id), name: String(b.name).slice(0, 200),
    mime: b.mime || mimeFor(b.name), size: buf.length, stored_name: stored, kind: b.kind || 'document', uploaded_by: ctx.user.name, created_at: now() });
  audit(ctx, 'document.upload', 'document', id, { name: b.name });
  return get('SELECT * FROM documents WHERE id = ?', id);
});
GET('/api/documents/:id/download', (ctx) => {
  const d = visible(ctx, get('SELECT * FROM documents WHERE id = ?', ctx.params.id), 'Document');
  const file = path.join(UPLOAD_DIR, d.stored_name);
  if (!fs.existsSync(file)) throw notFound('File');
  ctx.streaming = true;
  const inline = ctx.query.inline === '1' && /^(image\/(png|jpeg|gif|webp)|application\/pdf|text\/plain)/.test(d.mime);
  ctx.res.writeHead(200, {
    'Content-Type': inline ? d.mime : 'application/octet-stream',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${d.name.replace(/[^\w.\- ()]/g, '_')}"`,
    'Content-Length': fs.statSync(file).size,
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
  });
  fs.createReadStream(file).pipe(ctx.res);
});
DEL('/api/documents/:id', { role: 'manager' }, (ctx) => {
  const d = visible(ctx, get('SELECT * FROM documents WHERE id = ?', ctx.params.id), 'Document');
  try { fs.rmSync(path.join(UPLOAD_DIR, d.stored_name), { force: true }); } catch { /* ignore */ }
  run('DELETE FROM documents WHERE id = ?', d.id);
  audit(ctx, 'document.delete', 'document', d.id, { name: d.name });
  return { ok: true };
});

// ---------- dashboards ----------
const DEFAULT_TILES = ['kpi_ready', 'kpi_online', 'kpi_alerts', 'kpi_tickets', 'kpi_mttr', 'kpi_energy', 'site_health', 'live_alerts', 'rooms_attention', 'alerts_trend', 'meetings_at_risk', 'automation_activity', 'utilization_trend', 'device_status'];
GET('/api/dashboards', (ctx) => {
  let rows = parse(all('SELECT * FROM dashboards WHERE user_id = ? ORDER BY id', ctx.user.id), 'tiles');
  if (!rows.length) {
    insert('dashboards', { user_id: ctx.user.id, name: 'Operations overview', tiles: DEFAULT_TILES, created_at: now(), updated_at: now() });
    rows = parse(all('SELECT * FROM dashboards WHERE user_id = ? ORDER BY id', ctx.user.id), 'tiles');
  }
  return rows;
});
POST('/api/dashboards', { role: 'viewer' }, (ctx) => {
  const id = insert('dashboards', { user_id: ctx.user.id, name: ctx.body.name || 'New dashboard', tiles: ctx.body.tiles || DEFAULT_TILES.slice(0, 6), created_at: now(), updated_at: now() });
  return parse(get('SELECT * FROM dashboards WHERE id = ?', id), 'tiles');
});
PUT('/api/dashboards/:id', { role: 'viewer' }, (ctx) => {
  const d = get('SELECT * FROM dashboards WHERE id = ? AND user_id = ?', ctx.params.id, ctx.user.id);
  if (!d) throw notFound('Dashboard');
  update('dashboards', d.id, { name: ctx.body.name ?? d.name, tiles: ctx.body.tiles ?? JSON.parse(d.tiles), updated_at: now() });
  return parse(get('SELECT * FROM dashboards WHERE id = ?', d.id), 'tiles');
});
DEL('/api/dashboards/:id', { role: 'viewer' }, (ctx) => {
  run('DELETE FROM dashboards WHERE id = ? AND user_id = ?', ctx.params.id, ctx.user.id);
  return { ok: true };
});

// ---------- search ----------
GET('/api/search', (ctx) => {
  const q = String(ctx.query.q || '').trim();
  if (q.length < 2) return { rooms: [], devices: [], tickets: [], alerts: [] };
  const like = `%${q}%`;
  const of = orgFilter(ctx, 'org_id');
  return {
    rooms: all(`SELECT id, name, type FROM rooms WHERE name LIKE ? ${of.sql} LIMIT 6`, like, ...of.params),
    devices: all(`SELECT id, name, category, manufacturer, model, status FROM devices WHERE (name LIKE ? OR serial LIKE ? OR ip LIKE ? OR asset_tag LIKE ? OR model LIKE ?) ${of.sql} LIMIT 8`, like, like, like, like, like, ...of.params),
    tickets: all(`SELECT id, number, title, status FROM tickets WHERE (title LIKE ? OR number LIKE ? OR external_ref LIKE ?) ${of.sql} ORDER BY created_at DESC LIMIT 5`, like, like, like, ...of.params),
    alerts: all(`SELECT id, title, severity, status FROM alerts WHERE title LIKE ? AND status != 'resolved' ${of.sql} ORDER BY created_at DESC LIMIT 5`, like, ...of.params),
  };
});

// ---------- live stream ----------
GET('/api/stream', (ctx) => {
  const client = openStream(ctx);
  client.res.write(`event: hello\ndata: ${JSON.stringify({ clients: clientCount(), scope: ctx.org })}\n\n`);
});

GET('/api/health', { auth: false }, () => ({ ok: true, time: now(), uptime_s: Math.round(process.uptime()) }));
