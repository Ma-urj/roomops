// Workflow automation engine: triggers (schedules, alerts, device state, meetings, occupancy,
// readiness, help requests, webhooks) drive sequential action steps with simple branching.
import { all, get, insert, update, parse, run } from '../lib/db.js';
import { bus } from '../lib/bus.js';
import { broadcast } from '../lib/http.js';
import { now, template, cronMatches, compareValues, MIN } from '../lib/util.js';
import { sim } from './simulator.js';
import { notify } from './notify.js';
import { createTicket } from './tickets.js';
import { runRoom, roomsInScope } from './readiness.js';

export const TRIGGER_TYPES = {
  manual: { label: 'Manual run', description: 'Started from the console or API' },
  schedule: { label: 'Schedule', description: 'Cron schedule, e.g. weekdays at 07:00', fields: ['cron'] },
  alert: { label: 'Alert raised', description: 'When an alert matching filters is raised', fields: ['severity', 'rule_id', 'category'] },
  device_status: { label: 'Device status change', description: 'When a device changes to a status', fields: ['to', 'category'] },
  booking_start: { label: 'Meeting starting', description: 'Relative to a booked meeting start (negative = before)', fields: ['offset_min'] },
  booking_end: { label: 'Meeting ended', description: 'Relative to a booked meeting end', fields: ['offset_min'] },
  occupancy_vacant: { label: 'Room vacant', description: 'Room unoccupied for N minutes with equipment still on', fields: ['after_min'] },
  readiness_failed: { label: 'Readiness test failed', description: 'A room failed its readiness test' },
  help_request: { label: 'Help requested', description: 'Someone pressed Help on a room panel' },
  webhook: { label: 'Inbound webhook', description: 'HTTP POST to the workflow hook URL' },
};

export const STEP_TYPES = {
  room_power: { label: 'Room power on/off', fields: ['target', 'room_id', 'state'] },
  device_command: { label: 'Send device command', fields: ['target', 'device_id', 'category', 'command', 'params'] },
  power_cycle: { label: 'Power-cycle device (PDU)', fields: ['target', 'device_id'] },
  delay: { label: 'Wait', fields: ['seconds'] },
  check_device: { label: 'Check device status', fields: ['target', 'device_id', 'expect'] },
  run_readiness: { label: 'Run readiness test', fields: ['target', 'room_id'] },
  notify: { label: 'Send notification', fields: ['channel', 'to', 'subject', 'message'] },
  create_ticket: { label: 'Create ticket', fields: ['priority', 'title', 'description'] },
  resolve_alert: { label: 'Resolve triggering alert', fields: ['resolution'] },
  set_maintenance: { label: 'Set maintenance mode', fields: ['target', 'device_id', 'on'] },
  http_request: { label: 'HTTP request', fields: ['method', 'url', 'body'] },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class WorkflowEngine {
  constructor() {
    this.workflows = [];
    this.lastMinute = -1;
    this.lastBookingCheck = now();
    this.vacancyFired = new Set();
    this.running = new Map();
    this.alertEngine = null;
  }

  load() {
    this.workflows = parse(all('SELECT * FROM workflows WHERE enabled = 1'), 'trigger', 'steps');
  }

  start(alertEngine) {
    this.alertEngine = alertEngine;
    this.load();
    bus.on('alert.raised', (e) => this.onEvent('alert', e));
    bus.on('device.status', (e) => this.onEvent('device_status', e));
    bus.on('readiness.failed', (e) => this.onEvent('readiness_failed', e));
    bus.on('support.requested', (e) => this.onEvent('help_request', e));
    setInterval(() => { try { this.timedChecks(); } catch (e) { console.error('[wf] timed', e); } }, 15_000).unref();
  }

  inScope(wf, room) {
    if (wf.org_id && room && wf.org_id !== room.org_id) return false;
    const s = wf.trigger?.scope || {};
    if (!room) return !s.site_id && !s.building_id && !s.room_ids?.length && !s.room_types?.length;
    if (s.site_id && Number(s.site_id) !== room.site_id) return false;
    if (s.building_id && Number(s.building_id) !== room.building_id) return false;
    if (s.room_ids?.length && !s.room_ids.map(Number).includes(room.id)) return false;
    if (s.room_types?.length && !s.room_types.includes(room.type)) return false;
    return true;
  }

  onEvent(type, e) {
    for (const wf of this.workflows) {
      const tr = wf.trigger || {};
      if (tr.type !== type) continue;
      const room = e.room || (e.device?.room_id ? sim.rooms.get(e.device.room_id) : null);
      if (wf.org_id && (e.device?.org_id ?? room?.org_id) !== wf.org_id) continue;
      if (room && !this.inScope(wf, roomRow(room.id) || room)) continue;
      if (type === 'alert') {
        if (tr.severity?.length && !tr.severity.includes(e.alert.severity)) continue;
        if (tr.rule_id && Number(tr.rule_id) !== e.alert.rule_id) continue;
        if (tr.category && e.device?.category !== tr.category) continue;
      }
      if (type === 'device_status') {
        if (tr.to && tr.to !== e.to) continue;
        if (tr.category && e.device.category !== tr.category) continue;
      }
      this.execute(wf, { type, device: e.device, room: room ? roomRow(room.id) : null, alert: e.alert, session: e.session, result: e.result });
    }
  }

  timedChecks() {
    const t = now();
    const d = new Date(t);
    const minuteKey = Math.floor(t / MIN);
    if (minuteKey !== this.lastMinute) {
      this.lastMinute = minuteKey;
      for (const wf of this.workflows) {
        if (wf.trigger?.type === 'schedule' && cronMatches(wf.trigger.cron, d)) this.execute(wf, { type: 'schedule', cron: wf.trigger.cron });
      }
    }
    const from = this.lastBookingCheck;
    this.lastBookingCheck = t;
    for (const wf of this.workflows) {
      const tr = wf.trigger || {};
      if (tr.type !== 'booking_start' && tr.type !== 'booking_end') continue;
      const off = Number(tr.offset_min || 0) * MIN;
      const col = tr.type === 'booking_start' ? 'start_at' : 'end_at';
      const rows = all(`SELECT * FROM bookings WHERE ${col} + ? > ? AND ${col} + ? <= ? AND status != 'cancelled'`, off, from, off, t);
      for (const b of rows) {
        const room = roomRow(b.room_id);
        if (!room || !this.inScope(wf, room)) continue;
        this.execute(wf, { type: tr.type, booking: b, room });
      }
    }
    for (const wf of this.workflows) {
      const tr = wf.trigger || {};
      if (tr.type !== 'occupancy_vacant') continue;
      const after = Number(tr.after_min || 15) * MIN;
      for (const room of sim.rooms.values()) {
        if (room.occupied || !room.vacant_since || t - room.vacant_since < after) continue;
        const key = `${wf.id}:${room.id}:${room.vacant_since}`;
        if (this.vacancyFired.has(key)) continue;
        const anyOn = [...sim.devices.values()].some((dv) => dv.room_id === room.id && ['display', 'projector', 'amplifier', 'lighting'].includes(dv.category) && dv.power === 'on');
        if (tr.only_if_powered !== false && !anyOn) continue;
        const row = roomRow(room.id);
        if (!this.inScope(wf, row)) continue;
        this.vacancyFired.add(key);
        this.execute(wf, { type: 'occupancy_vacant', room: row, vacant_min: Math.round((t - room.vacant_since) / MIN) });
      }
    }
    if (this.vacancyFired.size > 5000) this.vacancyFired.clear();
  }

  /** Execute a workflow; returns the run id immediately, runs asynchronously. */
  execute(wf, trig = { type: 'manual' }, actor = 'automation') {
    const key = `${wf.id}:${trig.device?.id || trig.room?.id || 'global'}`;
    if (this.running.has(key) && trig.type !== 'manual') return null;
    const t = now();
    const triggerInfo = {
      type: trig.type, device_id: trig.device?.id, device_name: trig.device?.name, room_id: trig.room?.id, room_name: trig.room?.name,
      alert_id: trig.alert?.id, alert_title: trig.alert?.title, booking_id: trig.booking?.id, booking_title: trig.booking?.title, actor,
    };
    const runId = insert('workflow_runs', { workflow_id: wf.id, org_id: wf.org_id ?? trig.room?.org_id ?? null, status: 'running', trigger_info: triggerInfo, log: [], started_at: t });
    this.running.set(key, runId);
    broadcast('workflow_run', { id: runId, workflow_id: wf.id, workflow_name: wf.name, status: 'running', trigger: triggerInfo, started_at: t }, wf.org_id);
    this.runSteps(wf, trig, runId, actor)
      .catch((e) => console.error('[wf] run failed', e))
      .finally(() => this.running.delete(key));
    return runId;
  }

  async runSteps(wf, trig, runId, actor) {
    const log = [];
    const push = (step, status, message) => {
      log.push({ ts: now(), step, status, message });
      update('workflow_runs', runId, { log });
      broadcast('workflow_run', { id: runId, workflow_id: wf.id, status: 'running', log }, wf.org_id);
    };
    const site = trig.room ? get('SELECT id, name FROM sites WHERE id = ?', trig.room.site_id) : null;
    const rc = {
      wf, trig, actor: `Workflow: ${wf.name}`, lastCheck: null, failed: false,
      vars: { device: trig.device ? { ...trig.device, state: undefined } : null, room: trig.room, alert: trig.alert, booking: trig.booking, site,
        workflow: { name: wf.name }, now: new Date().toLocaleString(), trigger: trig.type },
    };
    push('trigger', 'ok', describeTrigger(trig));
    let status = 'success';
    for (let i = 0; i < (wf.steps || []).length; i++) {
      const step = wf.steps[i];
      const label = `${i + 1}. ${STEP_TYPES[step.type]?.label || step.type}`;
      const when = step.when || 'always';
      if (when === 'check_passed' && rc.lastCheck !== true) { push(label, 'skipped', 'Condition not met (previous check did not pass)'); continue; }
      if (when === 'check_failed' && rc.lastCheck !== false) { push(label, 'skipped', 'Condition not met (previous check passed)'); continue; }
      try {
        const msg = await this.runStep(step, rc);
        push(label, 'ok', msg);
      } catch (e) {
        push(label, 'error', e.message);
        status = 'partial';
        if (step.stop_on_error) { status = 'failed'; break; }
      }
    }
    const t = now();
    update('workflow_runs', runId, { status, finished_at: t, log });
    run('UPDATE workflows SET run_count = run_count + 1, last_run_at = ?, last_status = ? WHERE id = ?', t, status, wf.id);
    broadcast('workflow_run', { id: runId, workflow_id: wf.id, workflow_name: wf.name, status, log, finished_at: t }, wf.org_id);
  }

  devicesFor(step, rc) {
    const target = step.target || 'trigger_device';
    if (target === 'trigger_device') {
      if (!rc.trig.device) throw new Error('Trigger has no device');
      return [sim.devices.get(rc.trig.device.id)].filter(Boolean);
    }
    if (target === 'device') return [sim.devices.get(Number(step.device_id))].filter(Boolean);
    if (target === 'room_category') {
      const roomId = rc.trig.room?.id || Number(step.room_id);
      if (!roomId) throw new Error('No room in context');
      return [...sim.devices.values()].filter((d) => d.room_id === roomId && (!step.category || d.category === step.category));
    }
    if (target === 'scope_category') {
      const rooms = new Set(this.scopeRooms(rc).map((r) => r.id));
      return [...sim.devices.values()].filter((d) => rooms.has(d.room_id) && (!step.category || d.category === step.category));
    }
    throw new Error(`Unknown target ${target}`);
  }

  scopeRooms(rc) {
    const s = { ...(rc.wf.trigger?.scope || {}) };
    return roomsInScope(s, rc.wf.org_id);
  }

  roomsFor(step, rc) {
    const target = step.target || 'trigger_room';
    if (target === 'trigger_room') {
      if (!rc.trig.room) throw new Error('Trigger has no room');
      return [rc.trig.room];
    }
    if (target === 'room') return [roomRow(Number(step.room_id))].filter(Boolean);
    if (target === 'scope') return this.scopeRooms(rc);
    throw new Error(`Unknown target ${target}`);
  }

  async runStep(step, rc) {
    const tpl = (s) => template(s, rc.vars);
    switch (step.type) {
      case 'delay': {
        const s = Math.min(Number(step.seconds || 5), 900);
        await sleep(s * 1000);
        return `Waited ${s}s`;
      }
      case 'room_power': {
        const rooms = this.roomsFor(step, rc);
        const on = step.state !== 'off';
        let ok = 0; let fail = 0;
        for (const r of rooms) {
          const res = sim.roomPower(r.id, on, rc.actor);
          ok += res.filter((x) => x.ok).length; fail += res.filter((x) => !x.ok).length;
        }
        return `Room power ${on ? 'ON' : 'OFF'} for ${rooms.length} room(s): ${ok} device(s) OK${fail ? `, ${fail} skipped/failed` : ''}`;
      }
      case 'device_command': {
        const devs = this.devicesFor(step, rc);
        if (!devs.length) throw new Error('No matching devices');
        const errors = [];
        let ok = 0;
        for (const d of devs) {
          try { sim.command(d.id, step.command, step.params || {}, rc.actor); ok++; } catch (e) { errors.push(`${d.name}: ${e.message}`); }
        }
        if (!ok) throw new Error(errors.join('; '));
        return `"${step.command}" sent to ${ok} device(s)${errors.length ? `; ${errors.length} failed` : ''}`;
      }
      case 'power_cycle': {
        const devs = this.devicesFor(step, rc);
        const msgs = [];
        for (const d of devs) {
          const o = sim.findOutlet(d.id);
          if (o) {
            if (o.pdu.status !== 'online') throw new Error(`PDU ${o.pdu.name} is ${o.pdu.status}`);
            sim.command(o.pdu.id, 'outlet_cycle', { outlet: String(o.outlet.n) }, rc.actor);
            msgs.push(`${d.name}: cycled ${o.pdu.name} outlet ${o.outlet.n}`);
          } else if (sim.findPoeSwitch(d.id)) {
            const p = sim.poeCycle(d.id, rc.actor);
            msgs.push(`${d.name}: cycled PoE port ${p.port} on ${p.switch.name}`);
          } else if (d.status === 'online') {
            sim.command(d.id, 'reboot', {}, rc.actor);
            msgs.push(`${d.name}: no PDU outlet mapped, soft reboot issued`);
          } else throw new Error(`${d.name}: no PDU outlet or PoE port to cycle and device is unreachable`);
        }
        return msgs.join('; ');
      }
      case 'check_device': {
        const devs = this.devicesFor(step, rc);
        if (step.metric) {
          const bad = devs.filter((d) => d.status !== 'online' || !compareValues(d.state?.[step.metric], step.operator || '==', step.value));
          rc.lastCheck = bad.length === 0;
          return rc.lastCheck ? `${step.metric} ${step.operator || '=='} ${step.value} on all ${devs.length} device(s) ✔`
            : `Check failed: ${bad.map((d) => `${d.name} ${step.metric}=${d.state?.[step.metric]}`).join(', ')}`;
        }
        const expect = step.expect || 'online';
        const bad = devs.filter((d) => d.status !== expect);
        rc.lastCheck = bad.length === 0;
        return rc.lastCheck ? `All ${devs.length} device(s) are ${expect} ✔` : `Check failed: ${bad.map((d) => `${d.name} is ${d.status}`).join(', ')}`;
      }
      case 'run_readiness': {
        const rooms = this.roomsFor(step, rc);
        const results = rooms.map((r) => runRoom(r.id, { trigger: 'workflow', actor: rc.actor }));
        const notReady = results.filter((r) => r.status === 'not_ready');
        rc.lastCheck = notReady.length === 0;
        return `Tested ${results.length} room(s): ${results.filter((r) => r.status === 'ready').length} ready, ${results.filter((r) => r.status === 'degraded').length} degraded, ${notReady.length} not ready`;
      }
      case 'notify': {
        const orgId = rc.trig.room?.org_id ?? rc.trig.device?.org_id ?? rc.wf.org_id ?? null;
        const r = await notify({ orgId, channel: step.channel || 'in_app', to: tpl(step.to), subject: tpl(step.subject || rc.wf.name), body: tpl(step.message || ''),
          link: rc.trig.alert ? `#/alerts/${rc.trig.alert.id}` : rc.trig.room ? `#/rooms/${rc.trig.room.id}` : null, severity: step.severity || 'info' });
        if (!r.ok) throw new Error(r.message || 'Notification failed');
        return `Notification sent via ${step.channel || 'in_app'}${r.simulated ? ' (demo mode)' : ''}`;
      }
      case 'create_ticket': {
        const room = rc.trig.room;
        const t = createTicket({
          orgId: room?.org_id ?? rc.trig.device?.org_id ?? rc.wf.org_id, roomId: room?.id ?? rc.trig.device?.room_id, deviceId: rc.trig.device?.id,
          alertId: rc.trig.alert?.id, title: tpl(step.title || rc.trig.alert?.title || rc.wf.name), description: tpl(step.description || ''),
          priority: step.priority || 'medium', source: 'workflow', requester: rc.actor,
        });
        rc.vars.ticket = t;
        return `Ticket ${t.number} created`;
      }
      case 'resolve_alert': {
        if (!rc.trig.alert) return 'No triggering alert (manual or non-alert run) — nothing to resolve';
        this.alertEngine.resolve(rc.trig.alert.id, rc.actor, tpl(step.resolution || 'Resolved automatically by workflow'));
        return `Alert #${rc.trig.alert.id} resolved`;
      }
      case 'set_maintenance': {
        const devs = this.devicesFor(step, rc);
        for (const d of devs) { d.maintenance = step.on ? 1 : 0; update('devices', d.id, { maintenance: d.maintenance }); }
        return `Maintenance ${step.on ? 'enabled' : 'disabled'} on ${devs.length} device(s)`;
      }
      case 'http_request': {
        if (!/^https?:\/\//.test(step.url || '')) throw new Error('A valid http(s) URL is required');
        const res = await fetch(tpl(step.url), {
          method: step.method || 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'RoomOps/1.0' },
          body: (step.method || 'POST') === 'GET' ? undefined : tpl(step.body || JSON.stringify({ workflow: rc.wf.name, trigger: rc.trig.type })),
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return `HTTP ${res.status}`;
      }
      default:
        throw new Error(`Unknown step type ${step.type}`);
    }
  }
}

function roomRow(id) {
  return id ? get('SELECT id, org_id, site_id, building_id, name, type, platform FROM rooms WHERE id = ?', id) : null;
}

function describeTrigger(t) {
  switch (t.type) {
    case 'alert': return `Alert raised: ${t.alert?.title}`;
    case 'device_status': return `${t.device?.name} changed status to ${t.device?.status}`;
    case 'schedule': return `Scheduled run (${t.cron})`;
    case 'booking_start': return `Meeting "${t.booking?.title}" in ${t.room?.name}`;
    case 'booking_end': return `Meeting "${t.booking?.title}" ended in ${t.room?.name}`;
    case 'occupancy_vacant': return `${t.room?.name} vacant for ${t.vacant_min} min with equipment on`;
    case 'readiness_failed': return `${t.room?.name} failed readiness (${t.result?.score}%)`;
    case 'help_request': return `Help requested in ${t.room?.name}`;
    case 'webhook': return 'Inbound webhook received';
    default: return `Started manually${t.by ? ` by ${t.by}` : ''}`;
  }
}

export const workflowEngine = new WorkflowEngine();
