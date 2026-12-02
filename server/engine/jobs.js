// Background jobs: firmware rollouts, readiness schedules, pre-meeting tests, gateway heartbeats.
import { all, get, insert, update, parse, run } from '../lib/db.js';
import { broadcast } from '../lib/http.js';
import { now, rand, randInt, chance, cronMatches, MIN, round } from '../lib/util.js';
import { sim } from './simulator.js';
import { runRoom, runScope, loadProfiles } from './readiness.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- Firmware ----------------
const activeJobs = new Set();

export function createFirmwareJob({ orgId, driverId, version, deviceIds, scheduledAt, actor }) {
  const t = now();
  const id = insert('firmware_jobs', {
    org_id: orgId ?? null, driver_id: driverId, target_version: version, device_ids: deviceIds, status: 'scheduled', progress: 0,
    log: [], scheduled_at: scheduledAt || t, created_by: actor, created_at: t,
  });
  if (!scheduledAt || scheduledAt <= t) startFirmwareJob(id);
  return id;
}

export function startFirmwareJob(id) {
  if (activeJobs.has(id)) return;
  activeJobs.add(id);
  runFirmwareJob(id).catch((e) => console.error('[fw] job failed', e)).finally(() => activeJobs.delete(id));
}

async function runFirmwareJob(id) {
  const job = parse(get('SELECT * FROM firmware_jobs WHERE id = ?', id), 'device_ids', 'log');
  if (!job || job.status === 'cancelled' || job.status === 'completed') return;
  const log = job.log || [];
  const push = (msg, level = 'info') => { log.push({ ts: now(), level, msg }); };
  update('firmware_jobs', id, { status: 'running', started_at: now() });
  push(`Rollout of ${job.target_version} started for ${job.device_ids.length} device(s)`);
  let done = 0; let failed = 0;
  const emitProgress = (status = 'running') => {
    const progress = Math.round((done / job.device_ids.length) * 100);
    update('firmware_jobs', id, { progress, log, status });
    broadcast('firmware_job', { id, progress, status, log: log.slice(-5) }, job.org_id);
  };
  emitProgress();
  const queue = [...job.device_ids];
  const worker = async () => {
    while (queue.length) {
      const cur = get('SELECT status FROM firmware_jobs WHERE id = ?', id);
      if (cur?.status === 'cancelled') return;
      const devId = queue.shift();
      const dev = sim.devices.get(devId);
      if (!dev) { push(`Device #${devId} no longer exists`, 'warn'); done++; continue; }
      if (dev.status !== 'online') { push(`${dev.name}: skipped (device ${dev.status})`, 'error'); failed++; done++; emitProgress(); continue; }
      if (dev.firmware === job.target_version) { push(`${dev.name}: already on ${job.target_version}`); done++; emitProgress(); continue; }
      const from = dev.firmware;
      dev.status = 'updating'; dev.status_since = now();
      sim.logEvent(dev, 'firmware', `Firmware update ${from} → ${job.target_version} started`, job.created_by);
      sim.persistOne(dev);
      push(`${dev.name}: transferring image (${from} → ${job.target_version})`);
      emitProgress();
      await sleep(randInt(6, 12) * 1000);
      if (chance(0.06)) {
        dev.status = 'online'; dev.status_since = now();
        sim.logEvent(dev, 'firmware', `Firmware update failed: image verification error — rolled back to ${from}`, 'system');
        push(`${dev.name}: verification failed, rolled back to ${from}`, 'error');
        failed++;
      } else {
        dev.firmware = job.target_version;
        dev.status = 'rebooting'; dev.status_since = now(); dev.rebootUntil = now() + randInt(12, 25) * 1000;
        sim.logEvent(dev, 'firmware', `Firmware updated to ${job.target_version}; rebooting`, 'system');
        push(`${dev.name}: updated to ${job.target_version}, rebooting`);
      }
      sim.persistOne(dev);
      done++;
      emitProgress();
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  const final = get('SELECT status FROM firmware_jobs WHERE id = ?', id);
  if (final?.status === 'cancelled') { push('Rollout cancelled', 'warn'); update('firmware_jobs', id, { log, finished_at: now() }); return; }
  push(`Rollout finished: ${done - failed} succeeded, ${failed} failed`, failed ? 'warn' : 'info');
  update('firmware_jobs', id, { status: failed ? (failed === done ? 'failed' : 'completed_with_errors') : 'completed', progress: 100, log, finished_at: now() });
  broadcast('firmware_job', { id, progress: 100, status: 'completed' }, job.org_id);
}

// ---------------- Scheduler loop ----------------
let lastMinute = -1;
let lastBookingWindow = now();

export function startJobs() {
  // resume interrupted firmware jobs
  for (const j of all(`SELECT id FROM firmware_jobs WHERE status = 'running'`)) update('firmware_jobs', j.id, { status: 'scheduled' });
  setInterval(() => { try { schedulerTick(); } catch (e) { console.error('[jobs] tick', e); } }, 15_000).unref();
  setInterval(() => { try { gatewayTick(); } catch (e) { console.error('[jobs] gateways', e); } }, 30_000).unref();
  gatewayTick();
}

function schedulerTick() {
  const t = now();
  for (const j of all(`SELECT id FROM firmware_jobs WHERE status = 'scheduled' AND scheduled_at <= ?`, t)) startFirmwareJob(j.id);

  const minuteKey = Math.floor(t / MIN);
  const profiles = loadProfiles();
  if (minuteKey !== lastMinute) {
    lastMinute = minuteKey;
    for (const p of profiles) {
      if (p.schedule && cronMatches(p.schedule, new Date(t))) {
        update('readiness_profiles', p.id, { last_run_at: t });
        setTimeout(() => runScope({ ...(p.scope || {}), org_id: p.org_id || p.scope?.org_id }, { trigger: 'scheduled', profile: p }), 0);
      }
    }
  }
  // pre-meeting readiness checks
  const from = lastBookingWindow;
  lastBookingWindow = t;
  for (const p of profiles) {
    if (!p.before_meeting_min) continue;
    const off = p.before_meeting_min * MIN;
    const rows = all(`SELECT b.room_id, r.org_id, r.site_id, r.type FROM bookings b JOIN rooms r ON r.id = b.room_id
                      WHERE b.start_at - ? > ? AND b.start_at - ? <= ? AND b.status = 'scheduled'`, off, from, off, t);
    const seen = new Set();
    for (const b of rows) {
      if (seen.has(b.room_id)) continue;
      if (p.org_id && b.org_id !== p.org_id) continue;
      if (p.scope?.site_id && Number(p.scope.site_id) !== b.site_id) continue;
      if (p.scope?.room_types?.length && !p.scope.room_types.includes(b.type)) continue;
      seen.add(b.room_id);
      try { runRoom(b.room_id, { trigger: 'pre-meeting', profile: p }); } catch { /* ignore */ }
    }
  }
}

function gatewayTick() {
  const t = now();
  for (const g of all('SELECT * FROM gateways')) {
    if (g.status === 'restarting') {
      if (t - g.last_seen > 30_000) update('gateways', g.id, { status: 'online', uptime_s: 0, last_seen: t });
      continue;
    }
    const devices = [...sim.devices.values()].filter((d) => d.gateway_id === g.id).length;
    update('gateways', g.id, {
      cpu: round(Math.min(95, 8 + devices * 0.35 + rand(-3, 6)), 1),
      memory: round(Math.min(95, 35 + devices * 0.25 + rand(-2, 2)), 1),
      uptime_s: (g.uptime_s || 0) + 30, last_seen: t,
    });
  }
}

export function restartGateway(id) {
  run(`UPDATE gateways SET status = 'restarting', last_seen = ? WHERE id = ?`, now(), id);
}
