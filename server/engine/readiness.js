// Automated Room Readiness: end-to-end functional testing of every device in a room.
import { all, get, insert, update, parse } from '../lib/db.js';
import { emit } from '../lib/bus.js';
import { broadcast } from '../lib/http.js';
import { CATEGORIES } from '../domain/categories.js';
import { now, randInt } from '../lib/util.js';
import { sim } from './simulator.js';

export const CHECK_GROUPS = [
  { key: 'connectivity', label: 'Network connectivity', description: 'Every device answers on the network' },
  { key: 'control', label: 'Control response', description: 'Devices acknowledge control-protocol commands' },
  { key: 'functional', label: 'Functional tests', description: 'Category-specific tests: video feeds, audio paths, registration, lamp life…' },
];

export function runRoom(roomId, { trigger = 'manual', profile = null, actor = 'system' } = {}) {
  const room = get('SELECT * FROM rooms WHERE id = ?', roomId);
  if (!room) throw new Error('Room not found');
  const groups = new Set(profile?.checks?.length ? profile.checks : CHECK_GROUPS.map((g) => g.key));
  const devices = [...sim.devices.values()].filter((d) => d.room_id === room.id && d.monitored);
  const results = [];
  let total = 0;
  let passed = 0;
  let criticalFail = false;
  let anyFail = false;
  let duration = 0;

  for (const dev of devices) {
    const cat = CATEGORIES[dev.category];
    const checks = [];
    if (groups.has('connectivity')) {
      checks.push({ key: 'reachable', name: 'Network reachability', critical: true, pass: dev.status !== 'offline',
        detail: dev.status === 'offline' ? 'No response to ICMP/TCP probe' : `Responded from ${dev.ip || 'gateway'}`, ms: randInt(20, 120) });
    }
    if (groups.has('control')) {
      const ok = dev.status === 'online';
      checks.push({ key: 'control', name: 'Control protocol', critical: true, pass: ok,
        detail: ok ? `${dev.driver?.protocol || 'Driver'} session OK` : `Device is ${dev.status}`, ms: randInt(60, 300) });
    }
    if (groups.has('functional') && dev.status === 'online' && cat?.checks) {
      try { checks.push(...cat.checks(dev)); } catch { /* ignore */ }
    }
    for (const c of checks) {
      total++;
      duration += c.ms || 0;
      if (c.pass) passed++;
      else { anyFail = true; if (c.critical) criticalFail = true; }
    }
    results.push({ device_id: dev.id, device_name: dev.name, category: dev.category, checks });
  }

  const score = total ? Math.round((passed / total) * 100) : 100;
  const status = criticalFail ? 'not_ready' : anyFail ? 'degraded' : 'ready';
  const t = now();
  const id = insert('readiness_results', {
    room_id: room.id, org_id: room.org_id, profile_id: profile?.id ?? null, status, score, checks: results,
    duration_ms: duration, trigger, run_at: t,
  });
  update('rooms', room.id, { readiness_status: status, readiness_score: score, readiness_at: t });
  const result = { id, room_id: room.id, room_name: room.name, org_id: room.org_id, status, score, checks: results, duration_ms: duration, trigger, run_at: t };
  broadcast('readiness', { id, room_id: room.id, status, score, run_at: t, trigger }, room.org_id);
  emit('readiness.completed', { room, result, actor });
  if (status === 'not_ready') emit('readiness.failed', { room, result });
  return result;
}

/** Run readiness across rooms matching a scope {org_id, site_id, building_id, room_ids, room_types}. */
export function runScope(scope = {}, opts = {}) {
  const rooms = roomsInScope(scope);
  return rooms.map((r) => {
    try { return runRoom(r.id, opts); } catch (e) { return { room_id: r.id, error: e.message }; }
  });
}

export function roomsInScope(scope = {}, orgId = null) {
  let sql = 'SELECT id, org_id, site_id, building_id, type FROM rooms WHERE 1=1';
  const p = [];
  const org = scope.org_id ?? orgId;
  if (org) { sql += ' AND org_id = ?'; p.push(org); }
  if (scope.site_id) { sql += ' AND site_id = ?'; p.push(scope.site_id); }
  if (scope.building_id) { sql += ' AND building_id = ?'; p.push(scope.building_id); }
  let rooms = all(sql, ...p);
  if (scope.room_ids?.length) rooms = rooms.filter((r) => scope.room_ids.map(Number).includes(r.id));
  if (scope.room_types?.length) rooms = rooms.filter((r) => scope.room_types.includes(r.type));
  return rooms;
}

export function loadProfiles() {
  return parse(all('SELECT * FROM readiness_profiles WHERE enabled = 1'), 'scope', 'checks');
}
