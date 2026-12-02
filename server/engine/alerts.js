// Alert rule engine: evaluates device state against rules, raises/auto-clears alerts,
// fans out notifications and optional automatic tickets.
import { all, get, run, insert, update, parse } from '../lib/db.js';
import { bus, emit } from '../lib/bus.js';
import { broadcast } from '../lib/http.js';
import { CATEGORIES } from '../domain/categories.js';
import { now, compareValues, DAY } from '../lib/util.js';
import { sim } from './simulator.js';
import { notify } from './notify.js';
import { createTicket } from './tickets.js';

const SLOW_TYPES = new Set(['firmware', 'warranty', 'drift']);
const SEV_RANK = { info: 1, warning: 2, major: 3, critical: 4 };

class AlertEngine {
  constructor() {
    this.rules = [];
    this.pending = new Map();
    this.open = new Map(); // `${rule}:${device}` or `${rule}:room:${room}` -> alert id
    this.lastSlow = 0;
  }

  load() {
    this.rules = parse(all('SELECT * FROM alert_rules WHERE enabled = 1'), 'notify');
    this.open.clear();
    for (const a of all(`SELECT id, rule_id, device_id, room_id FROM alerts WHERE status IN ('open','acknowledged')`)) {
      this.open.set(a.device_id ? `${a.rule_id}:${a.device_id}` : `${a.rule_id}:room:${a.room_id}`, a.id);
    }
  }

  start() {
    this.load();
    bus.on('sim.tick', ({ t }) => this.evaluate(t));
    bus.on('readiness.completed', ({ room, result }) => this.evaluateReadiness(room, result));
  }

  applies(rule, dev) {
    if (rule.org_id && rule.org_id !== dev.org_id) return false;
    if (rule.category && rule.category !== dev.category) return false;
    return true;
  }

  /** Returns { active: bool, message } or null when the rule does not apply. */
  check(rule, dev, t) {
    switch (rule.type) {
      case 'offline': {
        const active = dev.status === 'offline' && t - (dev.status_since || t) >= (rule.duration_s || 0) * 1000;
        return { active, hold: dev.status !== 'online' && !active, message: `Unreachable since ${new Date(dev.status_since || t).toLocaleTimeString()}${dev.fault ? ` — ${faultText(dev.fault)}` : ''}` };
      }
      case 'metric': {
        if (dev.status !== 'online') return { active: false, hold: true };
        const v = dev.state?.[rule.metric];
        if (v === undefined) return null;
        const cond = compareValues(v, rule.operator, rule.threshold);
        const key = `${rule.id}:${dev.id}`;
        if (!cond) { this.pending.delete(key); return { active: false }; }
        if (!this.pending.has(key)) this.pending.set(key, t);
        const active = t - this.pending.get(key) >= (rule.duration_s || 0) * 1000;
        const meta = CATEGORIES[dev.category]?.telemetry.find((m) => m.key === rule.metric);
        const shown = typeof v === 'number' ? Math.round(v * 10) / 10 : v;
        return { active, hold: !active, message: `${meta?.label || rule.metric} is ${shown}${meta?.unit ? ' ' + meta.unit : ''} (rule: ${rule.operator} ${rule.threshold})` };
      }
      case 'firmware': {
        const latest = dev.driver?.firmware_latest;
        if (!latest || !dev.firmware) return null;
        return { active: dev.firmware !== latest && dev.status !== 'updating', message: `Running ${dev.firmware}; latest available is ${latest}` };
      }
      case 'warranty': {
        if (!dev.warranty_expiry) return null;
        const exp = new Date(dev.warranty_expiry + 'T00:00:00').getTime();
        const days = Math.round((exp - t) / DAY);
        const within = Number(rule.threshold || 60);
        return { active: days >= 0 && days <= within, message: days < 0 ? `Warranty expired ${-days} days ago (${dev.warranty_expiry})` : `Warranty expires in ${days} days (${dev.warranty_expiry})` };
      }
      case 'drift': {
        if (!dev.baseline_config) return null;
        const diffs = diffKeys(dev.baseline_config, dev.config);
        return { active: diffs.length > 0, message: `Changed settings: ${diffs.slice(0, 5).join(', ')}${diffs.length > 5 ? '…' : ''}` };
      }
      default: return null;
    }
  }

  evaluate(t) {
    const slow = t - this.lastSlow >= 60_000;
    if (slow) this.lastSlow = t;
    for (const rule of this.rules) {
      if (rule.type === 'readiness') continue;
      if (SLOW_TYPES.has(rule.type) && !slow) continue;
      for (const dev of sim.devices.values()) {
        if (!dev.monitored || !this.applies(rule, dev)) continue;
        const res = this.check(rule, dev, t);
        if (!res) continue;
        const key = `${rule.id}:${dev.id}`;
        const openId = this.open.get(key);
        if (res.active && !openId && !dev.maintenance) this.raise(rule, dev, null, res.message);
        else if (!res.active && !res.hold && openId && rule.auto_resolve) this.resolve(openId, 'Auto-cleared', 'Condition returned to normal');
      }
    }
  }

  evaluateReadiness(room, result) {
    for (const rule of this.rules.filter((r) => r.type === 'readiness')) {
      if (rule.org_id && rule.org_id !== room.org_id) continue;
      const key = `${rule.id}:room:${room.id}`;
      const failing = result.status === 'not_ready' || (rule.threshold === 'degraded' && result.status === 'degraded');
      const openId = this.open.get(key);
      if (failing && !openId) {
        const failed = result.checks.flatMap((d) => d.checks.filter((c) => !c.pass).map((c) => `${d.device_name}: ${c.name}`));
        this.raise(rule, null, room, `Readiness score ${result.score}% — failed: ${failed.slice(0, 4).join('; ')}${failed.length > 4 ? '…' : ''}`);
      } else if (!failing && openId && rule.auto_resolve) this.resolve(openId, 'Auto-cleared', `Readiness test passed (${result.score}%)`);
    }
  }

  raise(rule, dev, room, message) {
    const t = now();
    const roomRow = room || (dev?.room_id ? get('SELECT id, name, org_id, site_id FROM rooms WHERE id = ?', dev.room_id) : null);
    const title = dev ? `${rule.name} — ${dev.name}` : `${rule.name} — ${roomRow?.name}`;
    const orgId = dev?.org_id ?? roomRow?.org_id ?? null;
    const id = insert('alerts', {
      org_id: orgId, rule_id: rule.id, device_id: dev?.id ?? null, room_id: dev?.room_id ?? roomRow?.id ?? null,
      severity: rule.severity, title, message, status: 'open', created_at: t, updated_at: t,
    });
    this.open.set(dev ? `${rule.id}:${dev.id}` : `${rule.id}:room:${roomRow.id}`, id);
    const alert = get('SELECT * FROM alerts WHERE id = ?', id);
    if (dev) sim.logEvent(dev, 'alert', `Alert raised: ${rule.name} (${rule.severity})`, 'system');
    broadcast('alert', { ...alert, room_name: roomRow?.name, device_name: dev?.name, raised: true }, orgId);
    const link = `#/alerts/${id}`;
    const channels = rule.notify?.length ? rule.notify : (SEV_RANK[rule.severity] >= 3 ? ['in_app'] : []);
    for (const ch of channels) {
      notify({ orgId, channel: ch, subject: `[${rule.severity.toUpperCase()}] ${title}`, body: `${message}${roomRow ? `\nRoom: ${roomRow.name}` : ''}`, link, severity: rule.severity });
    }
    if (rule.auto_ticket) {
      createTicket({ orgId, roomId: alert.room_id, deviceId: alert.device_id, alertId: id, title, description: message,
        priority: { critical: 'critical', major: 'high', warning: 'medium', info: 'low' }[rule.severity], source: 'alert', requester: 'Alert engine' });
    }
    emit('alert.raised', { alert, rule, device: dev, room: roomRow });
    return alert;
  }

  resolve(alertId, by, resolution) {
    const a = get('SELECT * FROM alerts WHERE id = ?', alertId);
    if (!a || a.status === 'resolved') { this.forget(alertId); return a; }
    const t = now();
    update('alerts', alertId, { status: 'resolved', resolved_at: t, resolved_by: by, resolution, updated_at: t });
    this.forget(alertId);
    if (a.ticket_id) {
      insert('ticket_comments', { ticket_id: a.ticket_id, author: 'RoomOps', body: `Linked alert resolved by ${by}: ${resolution}`, internal: 1, created_at: t });
    }
    const updated = get('SELECT * FROM alerts WHERE id = ?', alertId);
    broadcast('alert', { ...updated, resolved: true }, a.org_id);
    emit('alert.resolved', { alert: updated });
    return updated;
  }

  forget(alertId) {
    for (const [k, v] of this.open) if (v === alertId) this.open.delete(k);
  }
}

function faultText(f) {
  return { hung: 'device not responding', network: 'network path down', outlet_off: 'mains power removed', gateway: 'gateway offline' }[f] || f;
}

export function diffKeys(a, b, prefix = '') {
  const out = [];
  const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  for (const k of keys) {
    const va = a?.[k];
    const vb = b?.[k];
    const p = prefix ? `${prefix}.${k}` : k;
    if (va && vb && typeof va === 'object' && typeof vb === 'object' && !Array.isArray(va)) out.push(...diffKeys(va, vb, p));
    else if (JSON.stringify(va) !== JSON.stringify(vb)) out.push(p);
  }
  return out;
}

export const alertEngine = new AlertEngine();
