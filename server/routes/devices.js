// Devices & assets, remote control, telemetry, configuration management, driver library, firmware.
import { all, get, run, insert, update, parse, tx } from '../lib/db.js';
import { GET, POST, PUT, DEL, bad, notFound } from '../lib/http.js';
import { audit } from '../lib/auth.js';
import { now, HOUR, DAY, macAddress } from '../lib/util.js';
import { sim } from '../engine/simulator.js';
import { diffKeys, alertEngine } from '../engine/alerts.js';
import { createFirmwareJob } from '../engine/jobs.js';
import { CATEGORIES, CATEGORY_LIST, commandsFor } from '../domain/categories.js';
import { int, required, visible, orgFilter, pickFields } from './common.js';

GET('/api/categories', () => CATEGORY_LIST.map((c) => ({ ...c, telemetry: CATEGORIES[c.key].telemetry })));

// ---------- devices ----------
GET('/api/devices', (ctx) => {
  const of = orgFilter(ctx, 'd.org_id');
  let sql = `SELECT d.id, d.org_id, d.site_id, d.room_id, d.driver_id, d.name, d.category, d.manufacturer, d.model, d.serial, d.mac, d.ip, d.firmware,
      d.status, d.status_since, d.fault, d.power, d.monitored, d.maintenance, d.asset_tag, d.purchase_date, d.purchase_cost, d.warranty_expiry, d.eol_date, d.vendor, d.last_seen,
      r.name room_name, s.name site_name, o.name org_name, dr.firmware_latest,
      (SELECT COUNT(*) FROM alerts a WHERE a.device_id = d.id AND a.status != 'resolved') open_alerts
    FROM devices d LEFT JOIN rooms r ON r.id = d.room_id LEFT JOIN sites s ON s.id = d.site_id LEFT JOIN organizations o ON o.id = d.org_id
    LEFT JOIN drivers dr ON dr.id = d.driver_id WHERE 1=1 ${of.sql}`;
  const p = [...of.params];
  const q = ctx.query;
  if (q.room_id) { sql += ' AND d.room_id = ?'; p.push(int(q.room_id)); }
  if (q.site_id) { sql += ' AND d.site_id = ?'; p.push(int(q.site_id)); }
  if (q.category) { sql += ' AND d.category = ?'; p.push(q.category); }
  if (q.status) { sql += ' AND d.status = ?'; p.push(q.status); }
  if (q.manufacturer) { sql += ' AND d.manufacturer = ?'; p.push(q.manufacturer); }
  if (q.driver_id) { sql += ' AND d.driver_id = ?'; p.push(int(q.driver_id)); }
  if (q.q) { sql += ' AND (d.name LIKE ? OR d.serial LIKE ? OR d.ip LIKE ? OR d.model LIKE ? OR d.asset_tag LIKE ? OR r.name LIKE ?)'; const l = `%${q.q}%`; p.push(l, l, l, l, l, l); }
  if (q.alerts === '1') sql += ` AND EXISTS (SELECT 1 FROM alerts a WHERE a.device_id = d.id AND a.status != 'resolved')`;
  if (q.outdated === '1') sql += ' AND dr.firmware_latest IS NOT NULL AND d.firmware != dr.firmware_latest';
  sql += ' ORDER BY o.name, r.name, d.category, d.name';
  const rows = all(sql, ...p);
  for (const r of rows) { const l = sim.live(r.id); if (l) { r.status = l.status; r.power = l.power; r.fault = l.fault; r.firmware = l.firmware; } }
  return rows;
});

GET('/api/devices/:id', (ctx) => {
  const d = visible(ctx, parse(get(`SELECT d.*, r.name room_name, r.platform room_platform, s.name site_name, o.name org_name, g.name gateway_name
      FROM devices d LEFT JOIN rooms r ON r.id = d.room_id LEFT JOIN sites s ON s.id = d.site_id LEFT JOIN organizations o ON o.id = d.org_id
      LEFT JOIN gateways g ON g.id = d.gateway_id WHERE d.id = ?`, ctx.params.id), 'state', 'config', 'baseline_config'), 'Device');
  const live = sim.live(d.id);
  if (live) Object.assign(d, live);
  const driver = parse(get('SELECT * FROM drivers WHERE id = ?', d.driver_id), 'firmware_versions', 'options', 'telemetry');
  d.driver = driver;
  d.commands = commandsFor(d.category, driver);
  d.telemetry_meta = CATEGORIES[d.category]?.telemetry || [];
  d.alerts = all('SELECT * FROM alerts WHERE device_id = ? ORDER BY status = \'resolved\', created_at DESC LIMIT 25', d.id);
  d.drift = d.baseline_config ? diffKeys(d.baseline_config, d.config) : [];
  const outlet = sim.findOutlet(d.id);
  d.pdu_outlet = outlet ? { pdu_id: outlet.pdu.id, pdu_name: outlet.pdu.name, outlet: outlet.outlet.n, state: outlet.outlet.state } : null;
  const up = get('SELECT SUM(online_s) on_s, SUM(sampled_s) s, SUM(on_s) used_s, SUM(energy_wh) wh FROM device_daily WHERE device_id = ? AND date >= date(\'now\', \'-30 day\')', d.id);
  d.stats_30d = { uptime_pct: up?.s ? Math.round((up.on_s / up.s) * 10000) / 100 : null, usage_hours: up?.used_s ? Math.round(up.used_s / 360) / 10 : 0, energy_kwh: up?.wh ? Math.round(up.wh / 100) / 10 : 0 };
  if (!['manager', 'admin'].includes(ctx.user.role)) { delete d.config?.password; }
  return d;
});

POST('/api/devices', { role: 'manager' }, (ctx) => {
  const b = ctx.body;
  required(b, ['name', 'driver_id', 'room_id']);
  const room = visible(ctx, get('SELECT * FROM rooms WHERE id = ?', b.room_id), 'Room');
  const drv = parse(get('SELECT * FROM drivers WHERE id = ?', b.driver_id), 'options', 'firmware_versions');
  if (!drv) throw notFound('Driver');
  const cat = CATEGORIES[drv.category];
  const gw = get('SELECT id FROM gateways WHERE site_id = ? LIMIT 1', room.site_id);
  const config = cat.config(drv);
  const t = now();
  const id = insert('devices', {
    org_id: room.org_id, site_id: room.site_id, room_id: room.id, driver_id: drv.id, gateway_id: gw?.id ?? null, name: b.name, category: drv.category,
    manufacturer: drv.manufacturer, model: drv.model, serial: b.serial || null, mac: b.mac || macAddress(), ip: b.ip || null, firmware: b.firmware || drv.firmware_latest,
    status: 'online', status_since: t, power: cat.powerable ? 'off' : 'on', state: cat.init(drv, room), config, baseline_config: config, monitored: 1, maintenance: 0,
    asset_tag: b.asset_tag || null, purchase_date: b.purchase_date || null, purchase_cost: b.purchase_cost || null, warranty_expiry: b.warranty_expiry || null,
    eol_date: b.eol_date || null, vendor: b.vendor || null, notes: b.notes || null, last_seen: t, created_at: t,
  });
  sim.reloadDevice(id);
  audit(ctx, 'device.create', 'device', id, { name: b.name, model: drv.model });
  return get('SELECT * FROM devices WHERE id = ?', id);
});

PUT('/api/devices/:id', { role: 'manager' }, (ctx) => {
  const d = visible(ctx, get('SELECT * FROM devices WHERE id = ?', ctx.params.id), 'Device');
  const f = pickFields(ctx.body, ['name', 'serial', 'mac', 'ip', 'asset_tag', 'purchase_date', 'purchase_cost', 'warranty_expiry', 'eol_date', 'vendor', 'notes']);
  if (ctx.body.monitored !== undefined) f.monitored = ctx.body.monitored ? 1 : 0;
  if (ctx.body.maintenance !== undefined) f.maintenance = ctx.body.maintenance ? 1 : 0;
  if (ctx.body.room_id && int(ctx.body.room_id) !== d.room_id) {
    const room = visible(ctx, get('SELECT * FROM rooms WHERE id = ?', ctx.body.room_id), 'Room');
    Object.assign(f, { room_id: room.id, site_id: room.site_id, org_id: room.org_id });
  }
  update('devices', d.id, f);
  const dev = sim.reloadDevice(d.id);
  audit(ctx, 'device.update', 'device', d.id, f);
  return dev ? { ...get('SELECT * FROM devices WHERE id = ?', d.id) } : null;
});

POST('/api/devices/:id/maintenance', { role: 'technician' }, (ctx) => {
  const d = visible(ctx, get('SELECT * FROM devices WHERE id = ?', ctx.params.id), 'Device');
  const on = !!ctx.body.on;
  update('devices', d.id, { maintenance: on ? 1 : 0 });
  const dev = sim.devices.get(d.id);
  if (dev) dev.maintenance = on ? 1 : 0;
  sim.logEvent(dev || d, 'maintenance', `Maintenance mode ${on ? 'enabled' : 'disabled'}`, ctx.user.name);
  audit(ctx, on ? 'device.maintenance_on' : 'device.maintenance_off', 'device', d.id);
  return { ok: true };
});

DEL('/api/devices/:id', { role: 'manager' }, (ctx) => {
  const d = visible(ctx, get('SELECT * FROM devices WHERE id = ?', ctx.params.id), 'Device');
  tx(() => {
    run(`UPDATE alerts SET status = 'resolved', resolved_at = ?, resolved_by = ?, resolution = 'Device removed' WHERE device_id = ? AND status != 'resolved'`, now(), ctx.user.name, d.id);
    run('DELETE FROM devices WHERE id = ?', d.id);
  });
  sim.removeDevice(d.id);
  alertEngine.load();
  audit(ctx, 'device.delete', 'device', d.id, { name: d.name });
  return { ok: true };
});

POST('/api/devices/:id/command', { role: 'technician' }, (ctx) => {
  const d = visible(ctx, get('SELECT id, org_id, name FROM devices WHERE id = ?', ctx.params.id), 'Device');
  required(ctx.body, ['command']);
  try {
    const r = sim.command(d.id, ctx.body.command, ctx.body.params || {}, ctx.user.name);
    audit(ctx, 'device.command', 'device', d.id, { command: ctx.body.command, params: ctx.body.params });
    return r;
  } catch (e) { throw bad(e.message); }
});

POST('/api/devices/bulk', { role: 'technician' }, (ctx) => {
  const { ids, action, params } = ctx.body;
  if (!Array.isArray(ids) || !ids.length) throw bad('Select at least one device');
  const results = [];
  for (const id of ids.slice(0, 500)) {
    const d = get('SELECT id, org_id, name FROM devices WHERE id = ?', id);
    if (!d || (ctx.user.org_id && d.org_id !== ctx.user.org_id)) { results.push({ id, ok: false, message: 'Not found' }); continue; }
    try {
      if (action === 'backup') {
        const dev = sim.devices.get(d.id);
        insert('config_backups', { device_id: d.id, config: dev?.config || {}, note: 'Bulk backup', created_by: ctx.user.name, created_at: now() });
        results.push({ id, ok: true, message: 'Backed up' });
      } else if (action === 'maintenance_on' || action === 'maintenance_off') {
        const on = action === 'maintenance_on' ? 1 : 0;
        update('devices', d.id, { maintenance: on });
        const dev = sim.devices.get(d.id); if (dev) dev.maintenance = on;
        results.push({ id, ok: true });
      } else {
        const r = sim.command(d.id, action, params || {}, ctx.user.name);
        results.push({ id, ok: true, message: r.message });
      }
    } catch (e) { results.push({ id, name: d.name, ok: false, message: e.message }); }
  }
  audit(ctx, 'device.bulk_' + action, 'device', null, { count: ids.length });
  return { results, ok: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length };
});

GET('/api/devices/:id/metrics', (ctx) => {
  const d = visible(ctx, get('SELECT id, org_id FROM devices WHERE id = ?', ctx.params.id), 'Device');
  const hours = Math.min(int(ctx.query.hours, 24), 72);
  const since = now() - hours * HOUR;
  const rows = all('SELECT key, ts, value FROM metrics WHERE device_id = ? AND ts >= ? ORDER BY ts', d.id, since);
  const out = {};
  for (const r of rows) (out[r.key] ||= []).push([r.ts, r.value]);
  return out;
});
GET('/api/devices/:id/events', (ctx) => {
  const d = visible(ctx, get('SELECT id, org_id FROM devices WHERE id = ?', ctx.params.id), 'Device');
  return all('SELECT * FROM device_events WHERE device_id = ? ORDER BY ts DESC LIMIT ?', d.id, Math.min(int(ctx.query.limit, 100), 500));
});
GET('/api/devices/:id/usage', (ctx) => {
  const d = visible(ctx, get('SELECT id, org_id FROM devices WHERE id = ?', ctx.params.id), 'Device');
  return all('SELECT date, on_s, energy_wh, online_s, sampled_s FROM device_daily WHERE device_id = ? ORDER BY date DESC LIMIT 60', d.id).reverse();
});

// ---------- configuration management ----------
GET('/api/devices/:id/backups', (ctx) => {
  const d = visible(ctx, get('SELECT id, org_id FROM devices WHERE id = ?', ctx.params.id), 'Device');
  return parse(all('SELECT * FROM config_backups WHERE device_id = ? ORDER BY created_at DESC LIMIT 50', d.id), 'config');
});
POST('/api/devices/:id/backups', { role: 'technician' }, (ctx) => {
  const d = visible(ctx, get('SELECT id, org_id FROM devices WHERE id = ?', ctx.params.id), 'Device');
  const dev = sim.devices.get(d.id);
  const id = insert('config_backups', { device_id: d.id, config: dev?.config || {}, note: ctx.body.note || 'Manual backup', created_by: ctx.user.name, created_at: now() });
  sim.logEvent(dev, 'config', 'Configuration backed up', ctx.user.name);
  audit(ctx, 'device.config_backup', 'device', d.id);
  return { id };
});
POST('/api/devices/:id/backups/:bid/restore', { role: 'manager' }, (ctx) => {
  const d = visible(ctx, get('SELECT id, org_id FROM devices WHERE id = ?', ctx.params.id), 'Device');
  const bk = parse(get('SELECT * FROM config_backups WHERE id = ? AND device_id = ?', ctx.params.bid, d.id), 'config');
  if (!bk) throw notFound('Backup');
  const dev = sim.devices.get(d.id);
  if (!dev || dev.status !== 'online') throw bad('Device must be online to restore configuration');
  dev.config = bk.config;
  sim.persistOne(dev);
  sim.logEvent(dev, 'config', `Configuration restored from backup of ${new Date(bk.created_at).toLocaleString()}`, ctx.user.name);
  audit(ctx, 'device.config_restore', 'device', d.id, { backup: bk.id });
  return { ok: true };
});
POST('/api/devices/:id/baseline', { role: 'manager' }, (ctx) => {
  const d = visible(ctx, get('SELECT id, org_id FROM devices WHERE id = ?', ctx.params.id), 'Device');
  const dev = sim.devices.get(d.id);
  update('devices', d.id, { baseline_config: dev.config });
  dev.baseline_config = JSON.parse(JSON.stringify(dev.config));
  sim.logEvent(dev, 'config', 'Current configuration approved as baseline', ctx.user.name);
  audit(ctx, 'device.baseline_set', 'device', d.id);
  return { ok: true };
});
PUT('/api/devices/:id/config', { role: 'manager' }, (ctx) => {
  const d = visible(ctx, get('SELECT id, org_id FROM devices WHERE id = ?', ctx.params.id), 'Device');
  const dev = sim.devices.get(d.id);
  if (!dev || dev.status !== 'online') throw bad('Device must be online to push configuration');
  if (typeof ctx.body.config !== 'object' || !ctx.body.config) throw bad('config object required');
  dev.config = ctx.body.config;
  sim.persistOne(dev);
  sim.logEvent(dev, 'config', 'Configuration pushed from console', ctx.user.name);
  audit(ctx, 'device.config_push', 'device', d.id);
  return { ok: true };
});

// ---------- drivers ----------
GET('/api/drivers', (ctx) => {
  let sql = `SELECT dr.*, (SELECT COUNT(*) FROM devices d WHERE d.driver_id = dr.id) device_count FROM drivers dr WHERE 1=1`;
  const p = [];
  if (ctx.query.category) { sql += ' AND dr.category = ?'; p.push(ctx.query.category); }
  if (ctx.query.q) { sql += ' AND (dr.manufacturer LIKE ? OR dr.model LIKE ? OR dr.protocol LIKE ?)'; const l = `%${ctx.query.q}%`; p.push(l, l, l); }
  return parse(all(sql + ' ORDER BY dr.category, dr.manufacturer, dr.model', ...p), 'firmware_versions', 'options', 'commands', 'telemetry');
});
GET('/api/drivers/:id', (ctx) => {
  const d = parse(get('SELECT * FROM drivers WHERE id = ?', ctx.params.id), 'firmware_versions', 'options', 'commands', 'telemetry');
  if (!d) throw notFound('Driver');
  d.devices = all('SELECT id, name, firmware, status FROM devices WHERE driver_id = ? ' + (ctx.org ? 'AND org_id = ' + Number(ctx.org) : '') + ' ORDER BY name LIMIT 200', d.id);
  return d;
});
POST('/api/drivers', { role: 'manager' }, (ctx) => {
  const b = ctx.body;
  required(b, ['manufacturer', 'model', 'category', 'protocol']);
  const cat = CATEGORIES[b.category];
  if (!cat) throw bad('Unknown category');
  const versions = (b.firmware_versions || [b.firmware_latest || '1.0.0']).filter(Boolean);
  const drv = { manufacturer: b.manufacturer, model: b.model, category: b.category, protocol: b.protocol, options: b.options || {} };
  const id = insert('drivers', { ...drv, version: '1.0.0-custom', firmware_latest: b.firmware_latest || versions.at(-1), firmware_versions: versions,
    description: b.description || `Custom ${cat.label} driver`, custom: 1, commands: commandsFor(b.category, drv), telemetry: cat.telemetry,
    power_on_w: b.power_on_w ?? cat.power.on, power_standby_w: b.power_standby_w ?? cat.power.standby, rated_life_h: b.rated_life_h ?? null, created_at: now() });
  sim.reloadDriver(id);
  audit(ctx, 'driver.create', 'driver', id, { model: b.model });
  return get('SELECT * FROM drivers WHERE id = ?', id);
});
PUT('/api/drivers/:id', { role: 'manager' }, (ctx) => {
  const d = parse(get('SELECT * FROM drivers WHERE id = ?', ctx.params.id), 'firmware_versions');
  if (!d) throw notFound('Driver');
  const b = ctx.body;
  const f = {};
  if (b.firmware_versions) f.firmware_versions = b.firmware_versions;
  if (b.firmware_latest) {
    f.firmware_latest = b.firmware_latest;
    const versions = f.firmware_versions || d.firmware_versions || [];
    if (!versions.includes(b.firmware_latest)) f.firmware_versions = [...versions, b.firmware_latest];
  }
  if (d.custom) Object.assign(f, pickFields(b, ['manufacturer', 'model', 'protocol', 'description', 'power_on_w', 'power_standby_w']));
  update('drivers', d.id, f);
  sim.reloadDriver(d.id);
  audit(ctx, 'driver.update', 'driver', d.id, f);
  return { ok: true };
});
DEL('/api/drivers/:id', { role: 'admin' }, (ctx) => {
  const d = get('SELECT * FROM drivers WHERE id = ?', ctx.params.id);
  if (!d) throw notFound('Driver');
  if (!d.custom) throw bad('Built-in drivers cannot be deleted');
  if (get('SELECT COUNT(*) n FROM devices WHERE driver_id = ?', d.id).n) throw bad('Driver is in use by devices');
  run('DELETE FROM drivers WHERE id = ?', d.id);
  return { ok: true };
});

// ---------- firmware ----------
GET('/api/firmware/compliance', (ctx) => {
  const of = orgFilter(ctx, 'd.org_id');
  const rows = all(`SELECT dr.id driver_id, dr.manufacturer, dr.model, dr.category, dr.firmware_latest, dr.firmware_versions, d.firmware, COUNT(*) n,
      SUM(CASE WHEN d.status = 'online' THEN 1 ELSE 0 END) online
    FROM devices d JOIN drivers dr ON dr.id = d.driver_id WHERE 1=1 ${of.sql} GROUP BY dr.id, d.firmware ORDER BY dr.category, dr.manufacturer`, ...of.params);
  const map = new Map();
  for (const r of rows) {
    let e = map.get(r.driver_id);
    if (!e) { e = { driver_id: r.driver_id, manufacturer: r.manufacturer, model: r.model, category: r.category, firmware_latest: r.firmware_latest, firmware_versions: JSON.parse(r.firmware_versions || '[]'), total: 0, current: 0, versions: [] }; map.set(r.driver_id, e); }
    e.total += r.n;
    if (r.firmware === r.firmware_latest) e.current += r.n;
    e.versions.push({ version: r.firmware, count: r.n });
  }
  return [...map.values()].map((e) => ({ ...e, outdated: e.total - e.current, compliance: Math.round((e.current / e.total) * 100) }));
});
GET('/api/firmware/jobs', (ctx) => {
  const of = orgFilter(ctx, 'j.org_id', true);
  return parse(all(`SELECT j.*, dr.manufacturer, dr.model FROM firmware_jobs j LEFT JOIN drivers dr ON dr.id = j.driver_id WHERE 1=1 ${of.sql} ORDER BY j.created_at DESC LIMIT 50`, ...of.params), 'device_ids', 'log');
});
POST('/api/firmware/jobs', { role: 'manager' }, (ctx) => {
  const b = ctx.body;
  required(b, ['driver_id', 'version']);
  const drv = parse(get('SELECT * FROM drivers WHERE id = ?', b.driver_id), 'firmware_versions');
  if (!drv) throw notFound('Driver');
  if (!drv.firmware_versions.includes(b.version)) throw bad('Version is not certified for this driver');
  let ids = Array.isArray(b.device_ids) && b.device_ids.length ? b.device_ids.map(Number) : null;
  const of = orgFilter(ctx, 'org_id');
  const candidates = all(`SELECT id FROM devices WHERE driver_id = ? AND (firmware IS NULL OR firmware != ?) ${of.sql}`, drv.id, b.version, ...of.params).map((r) => r.id);
  ids = ids ? ids.filter((i) => candidates.includes(i)) : candidates;
  if (!ids.length) throw bad('No devices need this version');
  const id = createFirmwareJob({ orgId: ctx.org, driverId: drv.id, version: b.version, deviceIds: ids, scheduledAt: b.scheduled_at ? int(b.scheduled_at) : null, actor: ctx.user.name });
  audit(ctx, 'firmware.job_create', 'firmware_job', id, { driver: drv.model, version: b.version, devices: ids.length });
  return { id, devices: ids.length };
});
POST('/api/firmware/jobs/:id/cancel', { role: 'manager' }, (ctx) => {
  const j = visible(ctx, get('SELECT * FROM firmware_jobs WHERE id = ?', ctx.params.id), 'Job');
  if (!['scheduled', 'running'].includes(j.status)) throw bad('Job is not active');
  update('firmware_jobs', j.id, { status: 'cancelled', finished_at: now() });
  audit(ctx, 'firmware.job_cancel', 'firmware_job', j.id);
  return { ok: true };
});
