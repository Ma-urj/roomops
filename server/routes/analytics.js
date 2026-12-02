// Dashboard summary, analytics (utilization, usage, performance, alerts, energy, assets), insights, exports.
import { all, get, getSetting, allSettings } from '../lib/db.js';
import { GET, bad } from '../lib/http.js';
import { now, DAY, HOUR, MIN, dayKey, startOfDay, round, csv, addDays } from '../lib/util.js';
import { sim } from '../engine/simulator.js';
import { deviceRisk, recommendations } from '../engine/insights.js';
import { int, orgFilter } from './common.js';

const BUSINESS_MIN_PER_DAY = 600;

function range(ctx, def = 30) {
  const days = Math.min(Math.max(int(ctx.query.days, def), 1), 365);
  const t = now();
  return { days, from: dayKey(t - days * DAY), fromTs: startOfDay(t) - days * DAY, to: dayKey(t), t };
}
function dateSeries(fromDate, days) {
  return Array.from({ length: days + 1 }, (_, i) => addDays(fromDate, i));
}
const weekday = (d) => { const x = new Date(d + 'T00:00:00').getDay(); return x >= 1 && x <= 5; };

// ---------- dashboard ----------
GET('/api/dashboard/summary', (ctx) => {
  const t = now();
  const ofR = orgFilter(ctx, 'org_id');
  const rooms = all(`SELECT id, name, readiness_status, org_id, site_id FROM rooms WHERE 1=1 ${ofR.sql}`, ...ofR.params);
  const roomIds = new Set(rooms.map((r) => r.id));
  const devs = [...sim.devices.values()].filter((d) => ctx.org == null || d.org_id === ctx.org);
  const alertCounts = { critical: 0, major: 0, warning: 0, info: 0 };
  for (const r of all(`SELECT severity, COUNT(*) n FROM alerts WHERE status != 'resolved' ${ofR.sql} GROUP BY severity`, ...ofR.params)) alertCounts[r.severity] = r.n;
  const tickets = get(`SELECT COUNT(*) n, SUM(CASE WHEN sla_due < ? THEN 1 ELSE 0 END) breached FROM tickets WHERE status NOT IN ('resolved','closed') ${ofR.sql}`, t, ...ofR.params);
  const mttr = get(`SELECT AVG(resolved_at - created_at) v, COUNT(*) n FROM alerts WHERE status = 'resolved' AND resolved_at >= ? ${ofR.sql}`, t - 7 * DAY, ...ofR.params);
  const mttrPrev = get(`SELECT AVG(resolved_at - created_at) v FROM alerts WHERE status = 'resolved' AND resolved_at >= ? AND resolved_at < ? ${ofR.sql}`, t - 14 * DAY, t - 7 * DAY, ...ofR.params);
  const selfHealed = get(`SELECT COUNT(*) n FROM alerts WHERE resolved_by LIKE 'Workflow:%' AND resolved_at >= ? ${ofR.sql}`, t - 7 * DAY, ...ofR.params).n;
  const ofD = orgFilter(ctx, 'd.org_id');
  const energyToday = get(`SELECT SUM(dd.energy_wh) wh FROM device_daily dd JOIN devices d ON d.id = dd.device_id WHERE dd.date = ? ${ofD.sql}`, dayKey(t), ...ofD.params)?.wh || 0;
  const pendingWh = [...sim.daily.entries()].filter(([id]) => devs.some((d) => d.id === id)).reduce((s, [, a]) => s + a.energy_wh, 0);
  const liveKw = devs.reduce((s, d) => s + sim.devicePower(d), 0) / 1000;
  const util = get(`SELECT SUM(rd.booked_min) booked, COUNT(DISTINCT rd.room_id) rooms FROM room_daily rd JOIN rooms r ON r.id = rd.room_id WHERE rd.date >= ? ${orgFilter(ctx, 'r.org_id').sql}`, dayKey(t - 7 * DAY), ...ofR.params);
  const workdays = dateSeries(dayKey(t - 7 * DAY), 7).filter(weekday).length || 5;
  const utilization = rooms.length ? Math.round(((util?.booked || 0) / (rooms.length * workdays * BUSINESS_MIN_PER_DAY)) * 100) : 0;
  const support = get(`SELECT COUNT(*) n FROM support_sessions WHERE status = 'waiting' ${ofR.sql}`, ...ofR.params).n;
  const runs24 = get(`SELECT COUNT(*) n FROM workflow_runs WHERE started_at >= ? ${orgFilter(ctx, 'org_id', true).sql}`, t - DAY, ...ofR.params).n;

  const readiness = { ready: 0, degraded: 0, not_ready: 0, untested: 0 };
  for (const r of rooms) readiness[r.readiness_status || 'untested']++;
  const status = { online: 0, offline: 0, rebooting: 0, updating: 0, standby: 0 };
  for (const d of devs) {
    if (d.status === 'online' && d.power === 'off') status.standby++;
    else status[d.status] = (status[d.status] || 0) + 1;
  }
  const inUse = [...sim.rooms.values()].filter((r) => roomIds.has(r.id) && r.occupied).length;

  const sites = all(`SELECT s.id, s.name, o.name org_name,
      (SELECT COUNT(*) FROM rooms r WHERE r.site_id = s.id) rooms,
      (SELECT COUNT(*) FROM rooms r WHERE r.site_id = s.id AND r.readiness_status = 'ready') ready,
      (SELECT COUNT(*) FROM devices d WHERE d.site_id = s.id) devices,
      (SELECT COUNT(*) FROM devices d WHERE d.site_id = s.id AND d.status = 'offline') offline,
      (SELECT COUNT(*) FROM alerts a JOIN rooms r ON r.id = a.room_id WHERE r.site_id = s.id AND a.status != 'resolved') alerts,
      (SELECT COUNT(*) FROM alerts a JOIN rooms r ON r.id = a.room_id WHERE r.site_id = s.id AND a.status != 'resolved' AND a.severity = 'critical') critical
    FROM sites s JOIN organizations o ON o.id = s.org_id WHERE 1=1 ${orgFilter(ctx, 's.org_id').sql} ORDER BY o.name, s.name`, ...ofR.params);

  const recentAlerts = all(`SELECT a.id, a.title, a.severity, a.status, a.created_at, a.room_id, r.name room_name, o.name org_name FROM alerts a
      LEFT JOIN rooms r ON r.id = a.room_id LEFT JOIN organizations o ON o.id = a.org_id WHERE a.status != 'resolved' ${orgFilter(ctx, 'a.org_id').sql}
      ORDER BY CASE a.severity WHEN 'critical' THEN 0 WHEN 'major' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END, a.created_at DESC LIMIT 12`, ...ofR.params);

  const attention = all(`SELECT r.id, r.name, r.readiness_status, r.readiness_score, s.name site_name,
      (SELECT COUNT(*) FROM devices d WHERE d.room_id = r.id AND d.status = 'offline') offline,
      (SELECT COUNT(*) FROM alerts a WHERE a.room_id = r.id AND a.status != 'resolved') alerts,
      (SELECT COUNT(*) FROM alerts a WHERE a.room_id = r.id AND a.status != 'resolved' AND a.severity IN ('critical','major')) serious
    FROM rooms r JOIN sites s ON s.id = r.site_id WHERE 1=1 ${orgFilter(ctx, 'r.org_id').sql}`, ...ofR.params)
    .filter((r) => r.offline || r.serious || r.readiness_status === 'not_ready')
    .sort((a, b) => (b.offline * 3 + b.serious * 2 + (b.readiness_status === 'not_ready' ? 2 : 0)) - (a.offline * 3 + a.serious * 2 + (a.readiness_status === 'not_ready' ? 2 : 0)))
    .slice(0, 8);

  const atRisk = all(`SELECT b.id, b.title, b.organizer, b.start_at, b.room_id, r.name room_name, r.readiness_status,
      (SELECT COUNT(*) FROM devices d WHERE d.room_id = r.id AND d.status = 'offline') offline,
      (SELECT COUNT(*) FROM alerts a WHERE a.room_id = r.id AND a.status != 'resolved' AND a.severity IN ('critical','major')) serious
    FROM bookings b JOIN rooms r ON r.id = b.room_id WHERE b.start_at > ? AND b.start_at < ? AND b.status = 'scheduled' ${orgFilter(ctx, 'b.org_id').sql} ORDER BY b.start_at`, t, t + 3 * HOUR, ...ofR.params)
    .filter((b) => b.offline || b.serious || b.readiness_status === 'not_ready').slice(0, 8);

  const from14 = dayKey(t - 13 * DAY);
  const at = {};
  for (const r of all(`SELECT date(created_at / 1000, 'unixepoch', 'localtime') day, severity, COUNT(*) n FROM alerts WHERE created_at >= ? ${ofR.sql} GROUP BY day, severity`, startOfDay(t) - 13 * DAY, ...ofR.params)) {
    (at[r.day] ||= { critical: 0, major: 0, warning: 0, info: 0 })[r.severity] = r.n;
  }
  const alertsTrend = dateSeries(from14, 13).map((d) => ({ date: d, ...(at[d] || { critical: 0, major: 0, warning: 0, info: 0 }) }));
  const en = new Map(all(`SELECT dd.date, SUM(dd.energy_wh) wh FROM device_daily dd JOIN devices d ON d.id = dd.device_id WHERE dd.date >= ? ${ofD.sql} GROUP BY dd.date`, from14, ...ofD.params).map((r) => [r.date, r.wh]));
  const energyTrend = dateSeries(from14, 13).map((d) => ({ date: d, kwh: round((en.get(d) || 0) / 1000, 1) }));
  const ut = new Map(all(`SELECT rd.date, SUM(rd.booked_min) b, SUM(rd.occupied_min) o FROM room_daily rd JOIN rooms r ON r.id = rd.room_id WHERE rd.date >= ? ${orgFilter(ctx, 'r.org_id').sql} GROUP BY rd.date`, from14, ...ofR.params).map((r) => [r.date, r]));
  const utilTrend = dateSeries(from14, 13).map((d) => ({ date: d, booked: rooms.length ? round(((ut.get(d)?.b || 0) / (rooms.length * BUSINESS_MIN_PER_DAY)) * 100, 1) : 0, occupied: rooms.length ? round(((ut.get(d)?.o || 0) / (rooms.length * BUSINESS_MIN_PER_DAY)) * 100, 1) : 0, weekend: !weekday(d) }));

  const runs = all(`SELECT wr.id, wr.status, wr.started_at, wr.trigger_info, w.name workflow_name, w.category FROM workflow_runs wr JOIN workflows w ON w.id = wr.workflow_id
      WHERE 1=1 ${orgFilter(ctx, 'wr.org_id', true).sql} ORDER BY wr.started_at DESC LIMIT 10`, ...ofR.params).map((r) => ({ ...r, trigger_info: JSON.parse(r.trigger_info || '{}') }));
  const topDevices = all(`SELECT a.device_id, d.name, d.category, COUNT(*) n FROM alerts a JOIN devices d ON d.id = a.device_id WHERE a.created_at >= ? ${orgFilter(ctx, 'a.org_id').sql}
      GROUP BY a.device_id ORDER BY n DESC LIMIT 6`, t - 7 * DAY, ...ofR.params);
  let fwCurrent = 0; let fwOutdated = 0;
  for (const d of devs) { if (!d.driver?.firmware_latest) continue; if (d.firmware === d.driver.firmware_latest) fwCurrent++; else fwOutdated++; }

  return {
    kpis: {
      rooms: rooms.length, rooms_in_use: inUse, readiness, devices: devs.length, devices_online: devs.filter((d) => d.status === 'online').length,
      devices_offline: status.offline, alerts: alertCounts, alerts_total: Object.values(alertCounts).reduce((a, b) => a + b, 0),
      tickets_open: tickets?.n || 0, tickets_breached: tickets?.breached || 0, mttr_min: mttr?.v ? round(mttr.v / MIN, 1) : null,
      mttr_prev_min: mttrPrev?.v ? round(mttrPrev.v / MIN, 1) : null, energy_today_kwh: round((energyToday + pendingWh) / 1000, 1), live_kw: round(liveKw, 2),
      utilization_7d: utilization, support_waiting: support, self_healed_7d: selfHealed, automation_runs_24h: runs24,
    },
    sites, alerts_recent: recentAlerts, rooms_attention: attention, meetings_at_risk: atRisk, alerts_trend: alertsTrend, energy_trend: energyTrend,
    utilization_trend: utilTrend, device_status: status, firmware: { current: fwCurrent, outdated: fwOutdated }, runs, top_alert_devices: topDevices,
  };
});

// ---------- utilization ----------
GET('/api/analytics/utilization', (ctx) => {
  const { days, from, fromTs, t } = range(ctx);
  const ofR = orgFilter(ctx, 'r.org_id');
  let extra = '';
  const p = [...ofR.params];
  if (ctx.query.site_id) { extra = ' AND r.site_id = ?'; p.push(int(ctx.query.site_id)); }
  const workdays = dateSeries(from, days).filter(weekday).length || 1;
  const byRoom = all(`SELECT r.id, r.name, r.type, r.capacity, s.name site_name, COALESCE(SUM(rd.booked_min),0) booked_min, COALESCE(SUM(rd.occupied_min),0) occupied_min,
      COALESCE(SUM(rd.meetings),0) meetings, COALESCE(SUM(rd.no_shows),0) no_shows, COALESCE(MAX(rd.peak_people),0) peak
    FROM rooms r JOIN sites s ON s.id = r.site_id LEFT JOIN room_daily rd ON rd.room_id = r.id AND rd.date >= ? WHERE 1=1 ${ofR.sql}${extra} GROUP BY r.id ORDER BY booked_min DESC`, from, ...p)
    .map((r) => ({ ...r, occupied_min: Math.round(r.occupied_min), utilization: round((r.booked_min / (workdays * BUSINESS_MIN_PER_DAY)) * 100, 1),
      occupancy_ratio: r.booked_min ? round(Math.min(1.2, r.occupied_min / r.booked_min) * 100, 1) : 0, no_show_rate: r.meetings + r.no_shows ? round((r.no_shows / (r.meetings + r.no_shows)) * 100, 1) : 0,
      right_size: r.capacity ? round((r.peak / r.capacity) * 100) : null }));
  const byType = {};
  for (const r of byRoom) {
    const e = (byType[r.type] ||= { type: r.type, rooms: 0, booked_min: 0, occupied_min: 0, meetings: 0, no_shows: 0 });
    e.rooms++; e.booked_min += r.booked_min; e.occupied_min += r.occupied_min; e.meetings += r.meetings; e.no_shows += r.no_shows;
  }
  const types = Object.values(byType).map((e) => ({ ...e, utilization: round((e.booked_min / (e.rooms * workdays * BUSINESS_MIN_PER_DAY)) * 100, 1) }));
  const roomCount = byRoom.length || 1;
  const daily = all(`SELECT rd.date, SUM(rd.booked_min) b, SUM(rd.occupied_min) o, SUM(rd.meetings) m, SUM(rd.no_shows) ns FROM room_daily rd JOIN rooms r ON r.id = rd.room_id
      WHERE rd.date >= ? ${ofR.sql}${extra} GROUP BY rd.date ORDER BY rd.date`, from, ...p)
    .map((d) => ({ date: d.date, utilization: round((d.b / (roomCount * BUSINESS_MIN_PER_DAY)) * 100, 1), occupancy: round((d.o / (roomCount * BUSINESS_MIN_PER_DAY)) * 100, 1), meetings: d.m, no_shows: d.ns, weekend: !weekday(d.date) }));
  // hour-of-day × weekday heatmap from actual bookings
  const bookings = all(`SELECT b.start_at, b.end_at FROM bookings b JOIN rooms r ON r.id = b.room_id WHERE b.start_at >= ? AND b.start_at < ? AND b.status IN ('completed','in_progress') ${ofR.sql}${extra}`, Math.max(fromTs, t - 28 * DAY), t, ...p);
  const heat = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const b of bookings) {
    for (let m = b.start_at; m < b.end_at; m += 15 * MIN) { const d = new Date(m); heat[d.getDay()][d.getHours()] += 15; }
  }
  const weeks = Math.max(1, Math.min(4, days / 7));
  const heatmap = heat.map((row) => row.map((min) => round((min / (roomCount * 60 * weeks)) * 100, 1)));
  const totals = byRoom.reduce((a, r) => ({ booked: a.booked + r.booked_min, occupied: a.occupied + r.occupied_min, meetings: a.meetings + r.meetings, no_shows: a.no_shows + r.no_shows }), { booked: 0, occupied: 0, meetings: 0, no_shows: 0 });
  return {
    days, summary: {
      utilization: round((totals.booked / (roomCount * workdays * BUSINESS_MIN_PER_DAY)) * 100, 1), occupancy_ratio: totals.booked ? round((totals.occupied / totals.booked) * 100, 1) : 0,
      meetings: totals.meetings, no_show_rate: totals.meetings + totals.no_shows ? round((totals.no_shows / (totals.meetings + totals.no_shows)) * 100, 1) : 0,
      hours_booked: Math.round(totals.booked / 60), rooms: byRoom.length,
    },
    by_room: byRoom, by_type: types, daily, heatmap,
  };
});

// ---------- device usage ----------
GET('/api/analytics/devices', (ctx) => {
  const { days, from } = range(ctx);
  const ofD = orgFilter(ctx, 'd.org_id');
  const byCat = all(`SELECT d.category, COUNT(DISTINCT d.id) devices, SUM(dd.on_s) on_s, SUM(dd.energy_wh) wh, SUM(dd.online_s) online_s, SUM(dd.sampled_s) sampled_s
      FROM devices d LEFT JOIN device_daily dd ON dd.device_id = d.id AND dd.date >= ? WHERE 1=1 ${ofD.sql} GROUP BY d.category ORDER BY devices DESC`, from, ...ofD.params)
    .map((c) => ({ category: c.category, devices: c.devices, avg_hours_per_day: c.devices ? round((c.on_s || 0) / 3600 / c.devices / days, 1) : 0, energy_kwh: round((c.wh || 0) / 1000, 1),
      uptime: c.sampled_s ? round((c.online_s / c.sampled_s) * 100, 2) : null }));
  const powerable = "('display','projector','codec','pc','amplifier','lighting')";
  const usage = all(`SELECT d.id, d.name, d.category, r.name room_name, SUM(dd.on_s) on_s FROM devices d JOIN device_daily dd ON dd.device_id = d.id AND dd.date >= ?
      LEFT JOIN rooms r ON r.id = d.room_id WHERE d.category IN ${powerable} ${ofD.sql} GROUP BY d.id ORDER BY on_s DESC`, from, ...ofD.params)
    .map((u) => ({ ...u, hours: round(u.on_s / 3600, 1), hours_per_day: round(u.on_s / 3600 / days, 1) }));
  const uptime = all(`SELECT dd.date, SUM(dd.online_s) o, SUM(dd.sampled_s) s FROM device_daily dd JOIN devices d ON d.id = dd.device_id WHERE dd.date >= ? ${ofD.sql} GROUP BY dd.date ORDER BY dd.date`, from, ...ofD.params)
    .map((r) => ({ date: r.date, uptime: r.s ? round((r.o / r.s) * 100, 2) : null }));
  const byMfr = all(`SELECT d.manufacturer, COUNT(*) n FROM devices d WHERE 1=1 ${ofD.sql} GROUP BY d.manufacturer ORDER BY n DESC LIMIT 15`, ...ofD.params);
  return { days, by_category: byCat, most_used: usage.slice(0, 10), least_used: usage.slice(-10).reverse(), uptime, by_manufacturer: byMfr };
});

// ---------- performance & service ----------
GET('/api/analytics/performance', (ctx) => {
  const { days, from, fromTs, t } = range(ctx);
  const ofA = orgFilter(ctx, 'org_id');
  const ofD = orgFilter(ctx, 'd.org_id');
  const s = allSettings();
  const resolved = all(`SELECT created_at, resolved_at, resolved_by, severity, title FROM alerts WHERE status = 'resolved' AND resolved_at >= ? ${ofA.sql}`, fromTs, ...ofA.params);
  const auto = resolved.filter((a) => a.resolved_by?.startsWith('Workflow:') || a.resolved_by === 'Auto-cleared');
  const healed = resolved.filter((a) => a.resolved_by?.startsWith('Workflow:'));
  const mttrDaily = {};
  for (const a of resolved) {
    const d = dayKey(a.created_at);
    const e = (mttrDaily[d] ||= { sum: 0, n: 0, auto: 0 });
    e.sum += (a.resolved_at - a.created_at) / MIN; e.n++;
    if (a.resolved_by?.startsWith('Workflow:') || a.resolved_by === 'Auto-cleared') e.auto++;
  }
  const mttr = dateSeries(from, days).map((d) => ({ date: d, mttr_min: mttrDaily[d]?.n ? round(mttrDaily[d].sum / mttrDaily[d].n, 1) : null, auto_pct: mttrDaily[d]?.n ? round((mttrDaily[d].auto / mttrDaily[d].n) * 100) : null, resolved: mttrDaily[d]?.n || 0 }));
  const up = get(`SELECT SUM(dd.online_s) o, SUM(dd.sampled_s) s FROM device_daily dd JOIN devices d ON d.id = dd.device_id WHERE dd.date >= ? ${ofD.sql}`, from, ...ofD.params);
  const failures = get(`SELECT COUNT(*) n FROM alerts WHERE rule_id IN (SELECT id FROM alert_rules WHERE type = 'offline') AND created_at >= ? ${ofA.sql}`, fromTs, ...ofA.params).n;
  const deviceCount = get(`SELECT COUNT(*) n FROM devices d WHERE 1=1 ${ofD.sql}`, ...ofD.params).n;
  const bySite = all(`SELECT s.name, SUM(dd.online_s) o, SUM(dd.sampled_s) s2 FROM device_daily dd JOIN devices d ON d.id = dd.device_id JOIN sites s ON s.id = d.site_id
      WHERE dd.date >= ? ${ofD.sql} GROUP BY s.id ORDER BY s.name`, from, ...ofD.params).map((r) => ({ site: r.name, uptime: r.s2 ? round((r.o / r.s2) * 100, 2) : null }));
  const ofT = orgFilter(ctx, 'org_id');
  const tix = all(`SELECT created_at, resolved_at, sla_due, status FROM tickets WHERE created_at >= ? ${ofT.sql}`, fromTs, ...ofT.params);
  const resolvedT = tix.filter((x) => x.resolved_at);
  const slaMet = resolvedT.filter((x) => x.resolved_at <= x.sla_due).length;
  const ticketDaily = {};
  for (const x of tix) { (ticketDaily[dayKey(x.created_at)] ||= { opened: 0, resolved: 0 }).opened++; if (x.resolved_at) (ticketDaily[dayKey(x.resolved_at)] ||= { opened: 0, resolved: 0 }).resolved++; }
  const ready = all(`SELECT date(run_at / 1000, 'unixepoch', 'localtime') day, COUNT(*) n, SUM(CASE WHEN status = 'ready' THEN 1 ELSE 0 END) ok FROM readiness_results WHERE run_at >= ? ${ofA.sql} GROUP BY day ORDER BY day`, fromTs, ...ofA.params)
    .map((r) => ({ date: r.day, pass_rate: round((r.ok / r.n) * 100, 1), tests: r.n }));
  const truckRoll = Number(s.truck_roll_cost || 165);
  return {
    days,
    summary: {
      uptime: up?.s ? round((up.o / up.s) * 100, 3) : null, mttr_min: resolved.length ? round(resolved.reduce((a, x) => a + (x.resolved_at - x.created_at), 0) / resolved.length / MIN, 1) : null,
      mtbf_hours: failures ? round((deviceCount * days * 24) / failures, 0) : null, alerts_resolved: resolved.length, auto_resolved_pct: resolved.length ? round((auto.length / resolved.length) * 100, 1) : 0,
      self_healed: healed.length, truck_rolls_avoided: healed.length, labor_savings: Math.round(healed.length * truckRoll),
      sla_compliance: resolvedT.length ? round((slaMet / resolvedT.length) * 100, 1) : null, tickets_opened: tix.length, tickets_resolved: resolvedT.length,
    },
    mttr, by_site: bySite, readiness: ready,
    tickets: dateSeries(from, days).map((d) => ({ date: d, opened: ticketDaily[d]?.opened || 0, resolved: ticketDaily[d]?.resolved || 0 })),
  };
});

// ---------- alerts analytics ----------
GET('/api/analytics/alerts', (ctx) => {
  const { days, from, fromTs } = range(ctx);
  const ofA = orgFilter(ctx, 'a.org_id');
  const rows = all(`SELECT a.severity, a.created_at, a.device_id, a.room_id, a.rule_id, d.name device_name, d.category, r.name room_name, s.name site_name, ar.name rule_name
      FROM alerts a LEFT JOIN devices d ON d.id = a.device_id LEFT JOIN rooms r ON r.id = a.room_id LEFT JOIN sites s ON s.id = r.site_id LEFT JOIN alert_rules ar ON ar.id = a.rule_id
      WHERE a.created_at >= ? ${ofA.sql}`, fromTs, ...ofA.params);
  const daily = {};
  const count = (map, key, extra = {}) => { if (key == null) return; const e = (map[key] ||= { key, n: 0, ...extra }); e.n++; };
  const devices = {}; const rooms = {}; const sites = {}; const rules = {}; const cats = {}; const hours = Array(24).fill(0);
  for (const a of rows) {
    const d = dayKey(a.created_at);
    (daily[d] ||= { critical: 0, major: 0, warning: 0, info: 0 })[a.severity]++;
    count(devices, a.device_name, { id: a.device_id, category: a.category });
    count(rooms, a.room_name, { id: a.room_id });
    count(sites, a.site_name);
    count(rules, a.rule_name);
    count(cats, a.category);
    hours[new Date(a.created_at).getHours()]++;
  }
  const top = (m, n = 10) => Object.values(m).sort((a, b) => b.n - a.n).slice(0, n);
  return {
    days, total: rows.length,
    by_severity: rows.reduce((acc, a) => ({ ...acc, [a.severity]: (acc[a.severity] || 0) + 1 }), {}),
    daily: dateSeries(from, days).map((d) => ({ date: d, ...(daily[d] || { critical: 0, major: 0, warning: 0, info: 0 }) })),
    top_devices: top(devices), top_rooms: top(rooms), top_sites: top(sites), top_rules: top(rules), by_category: top(cats, 20), by_hour: hours,
  };
});

// ---------- energy ----------
GET('/api/analytics/energy', (ctx) => {
  const { days, from } = range(ctx);
  const ofD = orgFilter(ctx, 'd.org_id');
  const s = allSettings();
  const cost = Number(s.energy_cost_kwh || 0.16);
  const co2 = Number(s.co2_kg_per_kwh || 0.39);
  const daily = all(`SELECT dd.date, SUM(dd.energy_wh) wh, SUM(CASE WHEN d.category IN ('display','projector','amplifier','lighting','codec','pc') THEN dd.energy_wh ELSE 0 END) controllable
      FROM device_daily dd JOIN devices d ON d.id = dd.device_id WHERE dd.date >= ? ${ofD.sql} GROUP BY dd.date ORDER BY dd.date`, from, ...ofD.params)
    .map((r) => ({ date: r.date, kwh: round(r.wh / 1000, 2), controllable_kwh: round(r.controllable / 1000, 2), cost: round((r.wh / 1000) * cost, 2), weekend: !weekday(r.date) }));
  const byCat = all(`SELECT d.category, SUM(dd.energy_wh) wh FROM device_daily dd JOIN devices d ON d.id = dd.device_id WHERE dd.date >= ? ${ofD.sql} GROUP BY d.category ORDER BY wh DESC`, from, ...ofD.params)
    .map((r) => ({ category: r.category, kwh: round(r.wh / 1000, 1) }));
  const bySite = all(`SELECT s.name site, SUM(dd.energy_wh) wh FROM device_daily dd JOIN devices d ON d.id = dd.device_id JOIN sites s ON s.id = d.site_id WHERE dd.date >= ? ${ofD.sql} GROUP BY s.id ORDER BY wh DESC`, from, ...ofD.params)
    .map((r) => ({ site: r.site, kwh: round(r.wh / 1000, 1), cost: round((r.wh / 1000) * cost, 0) }));
  const topRooms = all(`SELECT r.id, r.name, SUM(dd.energy_wh) wh FROM device_daily dd JOIN devices d ON d.id = dd.device_id JOIN rooms r ON r.id = d.room_id WHERE dd.date >= ? ${ofD.sql} GROUP BY r.id ORDER BY wh DESC LIMIT 10`, from, ...ofD.params)
    .map((r) => ({ id: r.id, name: r.name, kwh: round(r.wh / 1000, 1) }));
  // automation savings: compare the 30 days before automation went live with the period since
  const since = s.automation_since || dayKey(now() - 30 * DAY);
  const before = get(`SELECT SUM(dd.energy_wh) wh, COUNT(DISTINCT dd.date) n FROM device_daily dd JOIN devices d ON d.id = dd.device_id WHERE dd.date >= ? AND dd.date < ? ${ofD.sql}`, addDays(since, -30), since, ...ofD.params);
  const after = get(`SELECT SUM(dd.energy_wh) wh, COUNT(DISTINCT dd.date) n FROM device_daily dd JOIN devices d ON d.id = dd.device_id WHERE dd.date >= ? AND dd.date < ? ${ofD.sql}`, since, dayKey(now()), ...ofD.params);
  const beforeDaily = before?.n ? before.wh / before.n / 1000 : 0;
  const afterDaily = after?.n ? after.wh / after.n / 1000 : 0;
  const savedDaily = Math.max(0, beforeDaily - afterDaily);
  const total = daily.reduce((a, d) => a + d.kwh, 0);
  const devs = [...sim.devices.values()].filter((d) => ctx.org == null || d.org_id === ctx.org);
  const liveKw = devs.reduce((a, d) => a + sim.devicePower(d), 0) / 1000;
  const wasting = devs.filter((d) => ['display', 'projector'].includes(d.category) && d.power === 'on' && !sim.rooms.get(d.room_id)?.occupied);
  return {
    days, daily, by_category: byCat, by_site: bySite, top_rooms: topRooms,
    summary: {
      kwh: round(total, 1), cost: round(total * cost, 0), co2_kg: round(total * co2, 0), live_kw: round(liveKw, 2), cost_per_kwh: cost, currency: s.currency || 'USD',
      baseline_daily_kwh: round(beforeDaily, 1), current_daily_kwh: round(afterDaily, 1), reduction_pct: beforeDaily ? round((savedDaily / beforeDaily) * 100, 1) : 0,
      projected_annual_savings: Math.round(savedDaily * 365 * cost), projected_annual_co2_kg: Math.round(savedDaily * 365 * co2), automation_since: since,
      wasting_now: wasting.length, wasting_kw: round(wasting.reduce((a, d) => a + sim.devicePower(d), 0) / 1000, 2),
    },
  };
});

// ---------- assets & lifecycle ----------
GET('/api/analytics/assets', (ctx) => {
  const ofD = orgFilter(ctx, 'd.org_id');
  const t = now();
  const today = dayKey(t);
  const in90 = dayKey(t + 90 * DAY);
  const in365 = dayKey(t + 365 * DAY);
  const devices = all(`SELECT d.id, d.name, d.category, d.manufacturer, d.model, d.purchase_date, d.purchase_cost, d.warranty_expiry, d.eol_date, d.asset_tag, d.serial, d.vendor,
      r.name room_name, o.name org_name FROM devices d LEFT JOIN rooms r ON r.id = d.room_id LEFT JOIN organizations o ON o.id = d.org_id WHERE 1=1 ${ofD.sql}`, ...ofD.params);
  const value = devices.reduce((a, d) => a + (d.purchase_cost || 0), 0);
  const ages = devices.filter((d) => d.purchase_date).map((d) => (t - new Date(d.purchase_date).getTime()) / (365 * DAY));
  const bucket = { '<1y': 0, '1-2y': 0, '2-3y': 0, '3-5y': 0, '5-7y': 0, '7y+': 0 };
  for (const a of ages) bucket[a < 1 ? '<1y' : a < 2 ? '1-2y' : a < 3 ? '2-3y' : a < 5 ? '3-5y' : a < 7 ? '5-7y' : '7y+']++;
  const byCat = {};
  for (const d of devices) { const e = (byCat[d.category] ||= { category: d.category, count: 0, value: 0 }); e.count++; e.value += d.purchase_cost || 0; }
  // straight-line depreciation over the device's service life
  const book = devices.reduce((a, d) => {
    if (!d.purchase_cost || !d.purchase_date || !d.eol_date) return a;
    const s0 = new Date(d.purchase_date).getTime(); const e0 = new Date(d.eol_date).getTime();
    return a + d.purchase_cost * Math.max(0, 1 - (t - s0) / (e0 - s0));
  }, 0);
  const expiring = devices.filter((d) => d.warranty_expiry && d.warranty_expiry >= today && d.warranty_expiry <= in90).sort((a, b) => a.warranty_expiry.localeCompare(b.warranty_expiry));
  const eolSoon = devices.filter((d) => d.eol_date && d.eol_date <= in365).sort((a, b) => a.eol_date.localeCompare(b.eol_date));
  const refresh = {};
  for (const d of devices) { if (!d.eol_date) continue; const y = d.eol_date.slice(0, 4); const e = (refresh[y] ||= { year: y, count: 0, cost: 0 }); e.count++; e.cost += d.purchase_cost || 0; }
  return {
    summary: {
      total: devices.length, value: Math.round(value), book_value: Math.round(book), avg_age_years: ages.length ? round(ages.reduce((a, b) => a + b, 0) / ages.length, 1) : 0,
      warranty_active: devices.filter((d) => d.warranty_expiry && d.warranty_expiry >= today).length, warranty_expired: devices.filter((d) => d.warranty_expiry && d.warranty_expiry < today).length,
      warranty_expiring_90d: expiring.length, eol_past: devices.filter((d) => d.eol_date && d.eol_date < today).length, eol_12m: eolSoon.filter((d) => d.eol_date >= today).length,
    },
    age_buckets: Object.entries(bucket).map(([k, v]) => ({ bucket: k, count: v })),
    by_category: Object.values(byCat).sort((a, b) => b.value - a.value).map((c) => ({ ...c, value: Math.round(c.value) })),
    warranty_expiring: expiring.slice(0, 25), eol_soon: eolSoon.slice(0, 25),
    refresh_plan: Object.values(refresh).sort((a, b) => a.year.localeCompare(b.year)).map((r) => ({ ...r, cost: Math.round(r.cost) })),
  };
});

// ---------- ROI inputs ----------
GET('/api/analytics/roi', (ctx) => {
  const ofA = orgFilter(ctx, 'org_id');
  const s = allSettings();
  const t = now();
  const rooms = get(`SELECT COUNT(*) n FROM rooms WHERE 1=1 ${ofA.sql}`, ...ofA.params).n;
  const devices = get(`SELECT COUNT(*) n FROM devices WHERE 1=1 ${ofA.sql}`, ...ofA.params).n;
  const alerts30 = get(`SELECT COUNT(*) n, SUM(CASE WHEN resolved_by LIKE 'Workflow:%' THEN 1 ELSE 0 END) healed FROM alerts WHERE created_at >= ? ${ofA.sql}`, t - 30 * DAY, ...ofA.params);
  return { rooms, devices, incidents_month: alerts30.n, self_healed_month: alerts30.healed || 0, labor_rate: s.labor_rate || 85, truck_roll_cost: s.truck_roll_cost || 165, energy_cost_kwh: s.energy_cost_kwh || 0.16, currency: s.currency || 'USD' };
});

// ---------- insights ----------
GET('/api/insights', (ctx) => ({ risk: deviceRisk(ctx.org), recommendations: recommendations(ctx.org) }));

// ---------- CSV export ----------
GET('/api/export/:dataset', (ctx) => {
  const ds = ctx.params.dataset.replace(/\.csv$/, '');
  const of = orgFilter(ctx, 'x.org_id');
  let rows;
  switch (ds) {
    case 'devices':
      rows = all(`SELECT x.id, o.name organization, s.name site, r.name room, x.name, x.category, x.manufacturer, x.model, x.serial, x.mac, x.ip, x.firmware, x.status, x.power, x.asset_tag,
        x.purchase_date, x.purchase_cost, x.warranty_expiry, x.eol_date, x.vendor FROM devices x LEFT JOIN rooms r ON r.id = x.room_id LEFT JOIN sites s ON s.id = x.site_id
        LEFT JOIN organizations o ON o.id = x.org_id WHERE 1=1 ${of.sql} ORDER BY o.name, r.name, x.name`, ...of.params); break;
    case 'rooms':
      rows = all(`SELECT x.id, o.name organization, s.name site, b.name building, x.floor, x.name, x.type, x.capacity, x.platform, x.readiness_status, x.readiness_score FROM rooms x
        JOIN sites s ON s.id = x.site_id JOIN buildings b ON b.id = x.building_id JOIN organizations o ON o.id = x.org_id WHERE 1=1 ${of.sql} ORDER BY o.name, x.name`, ...of.params); break;
    case 'alerts':
      rows = all(`SELECT x.id, o.name organization, r.name room, d.name device, x.severity, x.title, x.message, x.status, datetime(x.created_at/1000,'unixepoch') created_utc,
        datetime(x.resolved_at/1000,'unixepoch') resolved_utc, x.resolved_by, x.resolution FROM alerts x LEFT JOIN rooms r ON r.id = x.room_id LEFT JOIN devices d ON d.id = x.device_id
        LEFT JOIN organizations o ON o.id = x.org_id WHERE x.created_at >= ? ${of.sql} ORDER BY x.created_at DESC`, now() - 90 * DAY, ...of.params); break;
    case 'tickets':
      rows = all(`SELECT x.number, o.name organization, r.name room, x.title, x.priority, x.status, x.source, x.requester, x.external_system, x.external_ref,
        datetime(x.created_at/1000,'unixepoch') created_utc, datetime(x.resolved_at/1000,'unixepoch') resolved_utc FROM tickets x LEFT JOIN rooms r ON r.id = x.room_id
        LEFT JOIN organizations o ON o.id = x.org_id WHERE 1=1 ${of.sql} ORDER BY x.created_at DESC`, ...of.params); break;
    case 'energy':
      rows = all(`SELECT dd.date, o.name organization, s.name site, r.name room, x.name device, x.category, ROUND(dd.energy_wh/1000.0, 3) kwh, ROUND(dd.on_s/3600.0, 2) hours_on
        FROM device_daily dd JOIN devices x ON x.id = dd.device_id LEFT JOIN rooms r ON r.id = x.room_id LEFT JOIN sites s ON s.id = x.site_id LEFT JOIN organizations o ON o.id = x.org_id
        WHERE dd.date >= ? ${of.sql} ORDER BY dd.date, r.name`, dayKey(now() - int(ctx.query.days, 30) * DAY), ...of.params); break;
    case 'utilization':
      rows = all(`SELECT rd.date, o.name organization, x.name room, x.type, x.capacity, rd.meetings, rd.booked_min, ROUND(rd.occupied_min) occupied_min, rd.no_shows, rd.peak_people
        FROM room_daily rd JOIN rooms x ON x.id = rd.room_id LEFT JOIN organizations o ON o.id = x.org_id WHERE rd.date >= ? ${of.sql} ORDER BY rd.date, x.name`, dayKey(now() - int(ctx.query.days, 30) * DAY), ...of.params); break;
    default: throw bad('Unknown dataset');
  }
  ctx.streaming = true;
  ctx.res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="roomops-${ds}-${dayKey()}.csv"` });
  ctx.res.end(csv(rows));
});
