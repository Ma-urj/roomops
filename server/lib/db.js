// SQLite persistence layer (Node's built-in node:sqlite, no native dependencies).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DATA_DIR = process.env.ROOMOPS_DATA_DIR || path.join(ROOT, 'data');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
export const DB_PATH = path.join(DATA_DIR, 'roomops.db');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

export let db = open();

function open() {
  const d = new DatabaseSync(DB_PATH);
  d.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;');
  return d;
}

const cache = new Map();
function stmt(sql) {
  let s = cache.get(sql);
  if (!s) { s = db.prepare(sql); cache.set(sql, s); }
  return s;
}
function norm(params) {
  return params.map((v) => {
    if (v === undefined) return null;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (v !== null && typeof v === 'object') return JSON.stringify(v);
    return v;
  });
}

export const all = (sql, ...p) => stmt(sql).all(...norm(p));
export const get = (sql, ...p) => stmt(sql).get(...norm(p));
export const run = (sql, ...p) => stmt(sql).run(...norm(p));
export const exec = (sql) => db.exec(sql);

let depth = 0;
export function tx(fn) {
  const sp = 'sp' + depth;
  db.exec(depth ? `SAVEPOINT ${sp}` : 'BEGIN');
  depth++;
  try {
    const r = fn();
    depth--;
    db.exec(depth ? `RELEASE ${sp}` : 'COMMIT');
    return r;
  } catch (e) {
    depth--;
    db.exec(depth ? `ROLLBACK TO ${sp}; RELEASE ${sp}` : 'ROLLBACK');
    throw e;
  }
}

export function insert(table, obj) {
  const keys = Object.keys(obj);
  const sql = `INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`;
  const r = run(sql, ...keys.map((k) => obj[k]));
  return Number(r.lastInsertRowid);
}

export function update(table, id, obj, idCol = 'id') {
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined);
  if (!keys.length) return 0;
  const sql = `UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE ${idCol} = ?`;
  return run(sql, ...keys.map((k) => obj[k]), id).changes;
}

/** Parse JSON columns of a row (or array of rows) in place. */
export function parse(rows, ...cols) {
  if (!rows) return rows;
  const one = (r) => {
    for (const c of cols) {
      if (typeof r[c] === 'string') {
        try { r[c] = JSON.parse(r[c]); } catch { /* leave as-is */ }
      }
    }
    return r;
  };
  return Array.isArray(rows) ? rows.map(one) : one(rows);
}

export function closeAndDelete() {
  try { db.close(); } catch { /* ignore */ }
  cache.clear();
  for (const f of [DB_PATH, DB_PATH + '-wal', DB_PATH + '-shm']) {
    try { fs.rmSync(f, { force: true }); } catch (e) {
      throw new Error(`Could not delete ${f} (${e.code || e.message}). Stop the running RoomOps server first, then retry.`);
    }
  }
  db = open();
}

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS organizations (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, slug TEXT UNIQUE, industry TEXT,
  contact_name TEXT, contact_email TEXT, sla_tier TEXT DEFAULT 'standard',
  branding TEXT DEFAULT '{}', created_at INTEGER);

CREATE TABLE IF NOT EXISTS sites (
  id INTEGER PRIMARY KEY, org_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL, address TEXT, city TEXT, country TEXT, timezone TEXT, lat REAL, lng REAL, created_at INTEGER);

CREATE TABLE IF NOT EXISTS buildings (
  id INTEGER PRIMARY KEY, site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  org_id INTEGER, name TEXT NOT NULL, floors INTEGER DEFAULT 1, created_at INTEGER);

CREATE TABLE IF NOT EXISTS gateways (
  id INTEGER PRIMARY KEY, site_id INTEGER REFERENCES sites(id) ON DELETE CASCADE, org_id INTEGER,
  name TEXT, hostname TEXT, ip TEXT, version TEXT, status TEXT DEFAULT 'online',
  cpu REAL DEFAULT 0, memory REAL DEFAULT 0, uptime_s INTEGER DEFAULT 0, last_seen INTEGER, created_at INTEGER);

CREATE TABLE IF NOT EXISTS rooms (
  id INTEGER PRIMARY KEY, org_id INTEGER, site_id INTEGER,
  building_id INTEGER NOT NULL REFERENCES buildings(id) ON DELETE CASCADE,
  name TEXT NOT NULL, floor INTEGER DEFAULT 1, type TEXT, capacity INTEGER, platform TEXT,
  occupied INTEGER DEFAULT 0, people_count INTEGER DEFAULT 0, vacant_since INTEGER,
  readiness_status TEXT, readiness_score INTEGER, readiness_at INTEGER,
  panel_token TEXT, panel_layout TEXT DEFAULT '{}', tags TEXT DEFAULT '[]', notes TEXT, created_at INTEGER);
CREATE INDEX IF NOT EXISTS idx_rooms_org ON rooms(org_id);

CREATE TABLE IF NOT EXISTS drivers (
  id INTEGER PRIMARY KEY, manufacturer TEXT, model TEXT, category TEXT, protocol TEXT, version TEXT,
  firmware_latest TEXT, firmware_versions TEXT DEFAULT '[]', description TEXT, custom INTEGER DEFAULT 0,
  commands TEXT DEFAULT '[]', telemetry TEXT DEFAULT '[]', options TEXT DEFAULT '{}',
  power_on_w REAL, power_standby_w REAL, rated_life_h INTEGER, created_at INTEGER);

CREATE TABLE IF NOT EXISTS devices (
  id INTEGER PRIMARY KEY, org_id INTEGER, site_id INTEGER,
  room_id INTEGER REFERENCES rooms(id) ON DELETE SET NULL,
  driver_id INTEGER REFERENCES drivers(id), gateway_id INTEGER,
  name TEXT, category TEXT, manufacturer TEXT, model TEXT, serial TEXT, mac TEXT, ip TEXT, firmware TEXT,
  status TEXT DEFAULT 'online', status_since INTEGER, fault TEXT, power TEXT DEFAULT 'off',
  state TEXT DEFAULT '{}', config TEXT DEFAULT '{}', baseline_config TEXT,
  monitored INTEGER DEFAULT 1, maintenance INTEGER DEFAULT 0,
  asset_tag TEXT, purchase_date TEXT, purchase_cost REAL, warranty_expiry TEXT, eol_date TEXT, vendor TEXT,
  notes TEXT, last_seen INTEGER, created_at INTEGER);
CREATE INDEX IF NOT EXISTS idx_devices_room ON devices(room_id);
CREATE INDEX IF NOT EXISTS idx_devices_org ON devices(org_id);

CREATE TABLE IF NOT EXISTS metrics (device_id INTEGER, ts INTEGER, key TEXT, value REAL);
CREATE INDEX IF NOT EXISTS idx_metrics ON metrics(device_id, key, ts);

CREATE TABLE IF NOT EXISTS device_events (
  id INTEGER PRIMARY KEY, device_id INTEGER, room_id INTEGER, org_id INTEGER,
  ts INTEGER, type TEXT, message TEXT, actor TEXT);
CREATE INDEX IF NOT EXISTS idx_devev ON device_events(device_id, ts);
CREATE INDEX IF NOT EXISTS idx_devev_room ON device_events(room_id, ts);

CREATE TABLE IF NOT EXISTS device_daily (
  device_id INTEGER, date TEXT, on_s INTEGER DEFAULT 0, energy_wh REAL DEFAULT 0,
  online_s INTEGER DEFAULT 0, sampled_s INTEGER DEFAULT 0, PRIMARY KEY (device_id, date));

CREATE TABLE IF NOT EXISTS room_daily (
  room_id INTEGER, date TEXT, meetings INTEGER DEFAULT 0, booked_min INTEGER DEFAULT 0,
  occupied_min INTEGER DEFAULT 0, no_shows INTEGER DEFAULT 0, peak_people INTEGER DEFAULT 0,
  PRIMARY KEY (room_id, date));

CREATE TABLE IF NOT EXISTS alert_rules (
  id INTEGER PRIMARY KEY, org_id INTEGER, name TEXT, description TEXT, enabled INTEGER DEFAULT 1,
  severity TEXT, type TEXT, category TEXT, metric TEXT, operator TEXT, threshold TEXT,
  duration_s INTEGER DEFAULT 0, auto_resolve INTEGER DEFAULT 1, auto_ticket INTEGER DEFAULT 0,
  notify TEXT DEFAULT '[]', created_at INTEGER);

CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY, org_id INTEGER, rule_id INTEGER, device_id INTEGER, room_id INTEGER,
  severity TEXT, title TEXT, message TEXT, status TEXT DEFAULT 'open', occurrences INTEGER DEFAULT 1,
  assignee_id INTEGER, ticket_id INTEGER, created_at INTEGER, updated_at INTEGER,
  acknowledged_at INTEGER, acknowledged_by TEXT, resolved_at INTEGER, resolved_by TEXT, resolution TEXT);
CREATE INDEX IF NOT EXISTS idx_alerts_status ON alerts(status, created_at);
CREATE INDEX IF NOT EXISTS idx_alerts_dev ON alerts(device_id);

CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY, number TEXT, org_id INTEGER, room_id INTEGER, device_id INTEGER, alert_id INTEGER,
  title TEXT, description TEXT, priority TEXT, status TEXT DEFAULT 'new', category TEXT, source TEXT,
  assignee_id INTEGER, requester TEXT, external_system TEXT, external_ref TEXT, sla_due INTEGER,
  created_at INTEGER, updated_at INTEGER, resolved_at INTEGER);

CREATE TABLE IF NOT EXISTS ticket_comments (
  id INTEGER PRIMARY KEY, ticket_id INTEGER REFERENCES tickets(id) ON DELETE CASCADE,
  author TEXT, user_id INTEGER, body TEXT, internal INTEGER DEFAULT 0, created_at INTEGER);

CREATE TABLE IF NOT EXISTS workflows (
  id INTEGER PRIMARY KEY, org_id INTEGER, name TEXT, description TEXT, category TEXT,
  enabled INTEGER DEFAULT 1, trigger TEXT DEFAULT '{}', steps TEXT DEFAULT '[]', hook_token TEXT,
  run_count INTEGER DEFAULT 0, last_run_at INTEGER, last_status TEXT,
  created_by TEXT, created_at INTEGER, updated_at INTEGER);

CREATE TABLE IF NOT EXISTS workflow_runs (
  id INTEGER PRIMARY KEY, workflow_id INTEGER REFERENCES workflows(id) ON DELETE CASCADE, org_id INTEGER,
  status TEXT, trigger_info TEXT, log TEXT DEFAULT '[]', started_at INTEGER, finished_at INTEGER);
CREATE INDEX IF NOT EXISTS idx_wfruns ON workflow_runs(workflow_id, started_at);

CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY, room_id INTEGER REFERENCES rooms(id) ON DELETE CASCADE, org_id INTEGER,
  title TEXT, organizer TEXT, attendees INTEGER, start_at INTEGER, end_at INTEGER, source TEXT,
  no_show INTEGER DEFAULT 0, status TEXT DEFAULT 'scheduled', checked_in_at INTEGER, created_at INTEGER);
CREATE INDEX IF NOT EXISTS idx_bookings ON bookings(room_id, start_at);
CREATE INDEX IF NOT EXISTS idx_bookings_start ON bookings(start_at);

CREATE TABLE IF NOT EXISTS readiness_profiles (
  id INTEGER PRIMARY KEY, org_id INTEGER, name TEXT, description TEXT, enabled INTEGER DEFAULT 1,
  schedule TEXT, before_meeting_min INTEGER, scope TEXT DEFAULT '{}', checks TEXT DEFAULT '[]',
  last_run_at INTEGER, created_at INTEGER);

CREATE TABLE IF NOT EXISTS readiness_results (
  id INTEGER PRIMARY KEY, room_id INTEGER, org_id INTEGER, profile_id INTEGER, status TEXT, score INTEGER,
  checks TEXT, duration_ms INTEGER, trigger TEXT, run_at INTEGER);
CREATE INDEX IF NOT EXISTS idx_ready ON readiness_results(room_id, run_at);

CREATE TABLE IF NOT EXISTS firmware_jobs (
  id INTEGER PRIMARY KEY, org_id INTEGER, driver_id INTEGER, target_version TEXT, device_ids TEXT,
  status TEXT, progress INTEGER DEFAULT 0, log TEXT DEFAULT '[]', scheduled_at INTEGER,
  started_at INTEGER, finished_at INTEGER, created_by TEXT, created_at INTEGER);

CREATE TABLE IF NOT EXISTS config_backups (
  id INTEGER PRIMARY KEY, device_id INTEGER REFERENCES devices(id) ON DELETE CASCADE,
  config TEXT, note TEXT, created_by TEXT, created_at INTEGER);

CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY, org_id INTEGER, entity_type TEXT, entity_id INTEGER, name TEXT, mime TEXT,
  size INTEGER, stored_name TEXT, kind TEXT, uploaded_by TEXT, created_at INTEGER);

CREATE TABLE IF NOT EXISTS support_sessions (
  id INTEGER PRIMARY KEY, org_id INTEGER, room_id INTEGER, status TEXT, issue TEXT, requester TEXT,
  tech_id INTEGER, tech_name TEXT, ticket_id INTEGER, rating INTEGER,
  created_at INTEGER, accepted_at INTEGER, closed_at INTEGER);

CREATE TABLE IF NOT EXISTS support_messages (
  id INTEGER PRIMARY KEY, session_id INTEGER REFERENCES support_sessions(id) ON DELETE CASCADE,
  sender TEXT, name TEXT, body TEXT, created_at INTEGER);

CREATE TABLE IF NOT EXISTS integrations (
  id INTEGER PRIMARY KEY, org_id INTEGER, type TEXT, name TEXT, enabled INTEGER DEFAULT 0,
  config TEXT DEFAULT '{}', last_status TEXT, last_message TEXT, last_used_at INTEGER, created_at INTEGER);

CREATE TABLE IF NOT EXISTS outbox (
  id INTEGER PRIMARY KEY, org_id INTEGER, integration_id INTEGER, channel TEXT, target TEXT, subject TEXT,
  body TEXT, status TEXT, response TEXT, created_at INTEGER);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY, org_id INTEGER, title TEXT, body TEXT, link TEXT, severity TEXT, created_at INTEGER);
CREATE INDEX IF NOT EXISTS idx_notif ON notifications(created_at);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, org_id INTEGER, name TEXT, email TEXT UNIQUE COLLATE NOCASE, password_hash TEXT,
  role TEXT, active INTEGER DEFAULT 1, phone TEXT, title TEXT, notif_read_at INTEGER DEFAULT 0,
  preferences TEXT DEFAULT '{}', last_login INTEGER, created_at INTEGER);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER, expires_at INTEGER, ip TEXT, user_agent TEXT);

CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE, name TEXT, prefix TEXT,
  key_hash TEXT, last_used_at INTEGER, created_at INTEGER);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY, org_id INTEGER, user_id INTEGER, actor TEXT, action TEXT, entity_type TEXT,
  entity_id INTEGER, details TEXT, ip TEXT, ts INTEGER);
CREATE INDEX IF NOT EXISTS idx_audit ON audit_log(ts);

CREATE TABLE IF NOT EXISTS dashboards (
  id INTEGER PRIMARY KEY, user_id INTEGER, name TEXT, tiles TEXT DEFAULT '[]', created_at INTEGER, updated_at INTEGER);

CREATE TABLE IF NOT EXISTS assistant_messages (
  id INTEGER PRIMARY KEY, user_id INTEGER, role TEXT, content TEXT, created_at INTEGER);
`;

export function migrate() {
  db.exec(SCHEMA);
}

export function getSetting(key, fallback = null) {
  const r = get('SELECT value FROM settings WHERE key = ?', key);
  if (!r) return fallback;
  try { return JSON.parse(r.value); } catch { return r.value; }
}
export function setSetting(key, value) {
  run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
}
export function allSettings() {
  const out = {};
  for (const r of all('SELECT key, value FROM settings')) {
    try { out[r.key] = JSON.parse(r.value); } catch { out[r.key] = r.value; }
  }
  return out;
}
