// Device estate simulator. Stands in for real device drivers/gateways: evolves telemetry,
// simulates meetings, occupancy, faults and recovery, and executes control commands.
import { all, get, run, tx, parse, getSetting } from '../lib/db.js';
import { CATEGORIES, commandsFor } from '../domain/categories.js';
import { emit } from '../lib/bus.js';
import { broadcast, broadcastFiltered } from '../lib/http.js';
import { now, rand, randInt, chance, round, dayKey, hash01, clamp, MIN, HOUR } from '../lib/util.js';

const TICK_MS = 5000;
const POE_CATEGORIES = new Set(['touch_panel', 'camera', 'microphone', 'occupancy_sensor', 'wireless_presentation']);
const METRIC_EVERY_MS = 5 * MIN;

export class Simulator {
  constructor() {
    this.devices = new Map();
    this.rooms = new Map();
    this.drivers = new Map();
    this.bookings = [];
    this.daily = new Map();
    this.roomAcc = new Map();
    this.lastTick = now();
    this.lastMetrics = now();
    this.lastFlush = now();
    this.lastBookingLoad = 0;
    this.lastPrune = 0;
    this.timer = null;
    this.paused = false;
    this.adhoc = new Map(); // roomId -> until (walk-in occupancy without booking)
  }

  load() {
    this.drivers.clear();
    for (const d of parse(all('SELECT * FROM drivers'), 'options', 'firmware_versions')) this.drivers.set(d.id, d);
    this.rooms.clear();
    for (const r of all('SELECT id, org_id, site_id, name, type, platform, occupied, people_count, vacant_since, capacity FROM rooms')) {
      this.rooms.set(r.id, { ...r, occupied: !!r.occupied, inCall: false });
    }
    this.devices.clear();
    for (const d of parse(all('SELECT * FROM devices'), 'state', 'config', 'baseline_config')) this.addDevice(d);
    this.loadBookings(true);
  }

  addDevice(row) {
    const dev = { ...row, driver: this.drivers.get(row.driver_id) || null, state: row.state || {}, config: row.config || {} };
    this.devices.set(dev.id, dev);
    return dev;
  }

  reloadDevice(id) {
    const row = parse(get('SELECT * FROM devices WHERE id = ?', id), 'state', 'config', 'baseline_config');
    if (!row) { this.devices.delete(id); return null; }
    const existing = this.devices.get(id);
    const dev = this.addDevice(row);
    if (existing) { dev.rebootUntil = existing.rebootUntil; dev.hotUntil = existing.hotUntil; }
    return dev;
  }
  removeDevice(id) { this.devices.delete(id); }
  reloadDriver(id) {
    const d = parse(get('SELECT * FROM drivers WHERE id = ?', id), 'options', 'firmware_versions');
    if (d) this.drivers.set(id, d); else this.drivers.delete(id);
    for (const dev of this.devices.values()) if (dev.driver_id === id) dev.driver = d || null;
  }
  reloadRoom(id) {
    const r = get('SELECT id, org_id, site_id, name, type, platform, occupied, people_count, vacant_since, capacity FROM rooms WHERE id = ?', id);
    if (!r) { this.rooms.delete(id); return; }
    const prev = this.rooms.get(id);
    this.rooms.set(id, { ...r, occupied: prev ? prev.occupied : !!r.occupied, inCall: prev?.inCall || false });
  }

  loadBookings(force = false) {
    const t = now();
    if (!force && t - this.lastBookingLoad < MIN) return;
    this.lastBookingLoad = t;
    this.bookings = all(`SELECT * FROM bookings WHERE end_at > ? AND start_at < ? AND status IN ('scheduled','in_progress') ORDER BY start_at`, t - MIN, t + 2 * HOUR);
  }
  refreshBookings() { this.loadBookings(true); }

  start() {
    if (this.timer) return;
    this.lastTick = now();
    this.timer = setInterval(() => {
      try { this.tick(); } catch (e) { console.error('[sim] tick failed', e); }
    }, TICK_MS);
    this.timer.unref?.();
  }
  stop() { clearInterval(this.timer); this.timer = null; }

  devicePower(dev) {
    if (dev.status === 'offline' && (dev.fault === 'outlet_off')) return 0;
    if (typeof dev.state.power_w === 'number') return dev.state.power_w;
    const cat = CATEGORIES[dev.category];
    const on = dev.driver?.power_on_w ?? cat?.power?.on ?? 5;
    const sb = dev.driver?.power_standby_w ?? cat?.power?.standby ?? on;
    return cat?.powerable ? (dev.power === 'on' ? on : sb) : on;
  }

  // ---------------- main loop ----------------
  tick() {
    if (this.paused) return;
    const t = now();
    const dt = clamp((t - this.lastTick) / 1000, 1, 30);
    this.lastTick = t;
    const hour = new Date(t).getHours();
    const faultMultiplier = Number(getSetting('sim_fault_rate', 1)) || 0;

    this.loadBookings();
    const statusChanges = [];
    const roomChanges = [];
    this.processBookings(t, roomChanges);
    this.processAdhoc(t, hour, roomChanges);

    for (const dev of this.devices.values()) {
      const room = this.rooms.get(dev.room_id) || {};
      const cat = CATEGORIES[dev.category];
      const prevStatus = dev.status;

      if (dev.status === 'rebooting' && t >= (dev.rebootUntil || 0)) {
        if (dev.fault === 'hung' && chance(0.15)) dev.status = 'offline';
        else if (dev.fault === 'network') dev.status = 'offline';
        else { dev.status = 'online'; dev.fault = null; cat?.onReboot?.(dev); }
      }

      if (dev.monitored && dev.status === 'online' && !dev.maintenance && faultMultiplier > 0) {
        // ~1 fault every 8–10 minutes across a 370-device estate at multiplier 1
        if (chance(3e-6 * dt * faultMultiplier)) { dev.status = 'offline'; dev.fault = 'hung'; }
        else if (chance(1.5e-6 * dt * faultMultiplier)) { dev.status = 'offline'; dev.fault = 'network'; }
        else if (dev.state.temperature_c != null && cat?.powerable && dev.power === 'on' && chance(2e-6 * dt * faultMultiplier)) {
          dev.hotUntil = t + randInt(4, 12) * MIN;
        }
      } else if (dev.status === 'offline') {
        if (dev.fault === 'network' && chance(0.003 * dt)) { dev.status = 'online'; dev.fault = null; }
        else if (dev.fault === 'hung' && chance(0.0006 * dt)) { dev.status = 'online'; dev.fault = null; }
        else if (!dev.fault && chance(0.01 * dt)) { dev.status = 'online'; }
      }

      if (dev.status === 'online' && cat) {
        const env = { dt, hour, ambient: 21, occupied: !!room.occupied, inCall: !!room.inCall, peopleCount: room.people_count || 0 };
        try { cat.tick(dev, env, this); } catch (e) { console.error('[sim] device tick', dev.id, e.message); }
        if (dev.hotUntil) {
          if (t < dev.hotUntil) dev.state.temperature_c = round(Math.min(95, (dev.state.temperature_c || 40) + rand(1.5, 3)), 1);
          else dev.hotUntil = null;
        }
        if (dev.state.temperature_c != null) dev.state.temperature_c = round(dev.state.temperature_c, 1);
        dev.last_seen = t;
      }

      if (dev.status !== prevStatus) {
        dev.status_since = t;
        statusChanges.push({ dev, from: prevStatus, to: dev.status });
      }

      // usage & energy accumulation
      let acc = this.daily.get(dev.id);
      if (!acc) { acc = { on_s: 0, energy_wh: 0, online_s: 0, sampled_s: 0 }; this.daily.set(dev.id, acc); }
      if (dev.monitored) {
        acc.sampled_s += dt;
        if (dev.status === 'online' || dev.status === 'updating') acc.online_s += dt;
      }
      if ((cat?.powerable ? dev.power === 'on' : dev.status === 'online')) acc.on_s += dt;
      acc.energy_wh += this.devicePower(dev) * dt / 3600;
    }

    for (const room of this.rooms.values()) {
      if (room.occupied) {
        let ra = this.roomAcc.get(room.id);
        if (!ra) { ra = { occ_s: 0, peak: 0 }; this.roomAcc.set(room.id, ra); }
        ra.occ_s += dt;
        ra.peak = Math.max(ra.peak, room.people_count || 0);
      }
    }

    this.persist(statusChanges);

    for (const ch of statusChanges) {
      const msg = ch.to === 'offline' ? `Device went offline${ch.dev.fault ? ` (${faultLabel(ch.dev.fault)})` : ''}` : `Status changed ${ch.from} → ${ch.to}`;
      this.logEvent(ch.dev, 'status', msg, 'system');
      emit('device.status', { device: ch.dev, from: ch.from, to: ch.to });
    }
    for (const rc of roomChanges) {
      broadcast('room', rc, rc.org_id);
      emit('room.occupancy', rc);
    }

    broadcastFiltered('devices', [...this.devices.values()].map(liveView), (it) => it.org_id);

    if (t - this.lastFlush >= MIN) { this.flushDaily(t); this.lastFlush = t; }
    if (t - this.lastMetrics >= METRIC_EVERY_MS) { this.writeMetrics(t); this.lastMetrics = t; }
    if (t - this.lastPrune >= HOUR) { this.prune(t); this.lastPrune = t; }
    emit('sim.tick', { t, dt });
  }

  processBookings(t, roomChanges) {
    const touched = new Set();
    for (const b of this.bookings) {
      const room = this.rooms.get(b.room_id);
      if (!room) continue;
      if (b.status === 'scheduled' && b.start_at <= t && b.end_at > t) {
        b.status = 'in_progress';
        run(`UPDATE bookings SET status = 'in_progress', checked_in_at = ? WHERE id = ?`, b.no_show ? null : t, b.id);
        this.roomDay(room.id, t, { meetings: b.no_show ? 0 : 1, booked_min: Math.round((b.end_at - b.start_at) / MIN), no_shows: b.no_show ? 1 : 0 });
        emit('booking.start', { booking: b, room });
        broadcast('booking', { id: b.id, room_id: b.room_id, status: b.status }, room.org_id);
        if (!b.no_show) {
          room.occupied = true;
          room.people_count = clamp(Math.round((b.attendees || 2) * rand(0.7, 1.1)), 1, room.capacity || 20);
          room.inCall = room.platform && room.platform !== 'None' && hash01('call' + b.id) < 0.72;
          touched.add(room.id);
          // people walking in usually turn the room on themselves
          if (chance(0.75)) this.roomPower(room.id, true, 'occupant', { quiet: true });
        }
      } else if (b.status === 'in_progress' && b.no_show && t - b.start_at > 10 * MIN) {
        b.status = 'released';
        run(`UPDATE bookings SET status = 'released' WHERE id = ?`, b.id);
        emit('booking.released', { booking: b, room });
        broadcast('booking', { id: b.id, room_id: b.room_id, status: b.status }, room.org_id);
      } else if (b.status === 'in_progress' && b.end_at <= t) {
        b.status = 'completed';
        run(`UPDATE bookings SET status = 'completed' WHERE id = ?`, b.id);
        emit('booking.end', { booking: b, room });
        broadcast('booking', { id: b.id, room_id: b.room_id, status: b.status }, room.org_id);
        const stillBooked = this.bookings.some((x) => x !== b && x.room_id === room.id && x.status === 'in_progress' && !x.no_show);
        if (!stillBooked && !b.no_show) {
          room.occupied = false; room.people_count = 0; room.inCall = false; room.vacant_since = t;
          touched.add(room.id);
          // ~45% of the time people leave without switching the room off
          if (chance(0.55)) this.roomPower(room.id, false, 'occupant', { quiet: true });
        }
      }
    }
    this.bookings = this.bookings.filter((b) => b.status === 'scheduled' || b.status === 'in_progress');
    for (const id of touched) {
      const r = this.rooms.get(id);
      run('UPDATE rooms SET occupied = ?, people_count = ?, vacant_since = ? WHERE id = ?', r.occupied, r.people_count, r.vacant_since ?? null, id);
      roomChanges.push({ id, org_id: r.org_id, occupied: r.occupied, people_count: r.people_count, inCall: r.inCall });
    }
  }

  processAdhoc(t, hour, roomChanges) {
    const weekday = new Date(t).getDay();
    const businessHours = hour >= 8 && hour < 18 && weekday >= 1 && weekday <= 5;
    for (const room of this.rooms.values()) {
      const until = this.adhoc.get(room.id);
      if (until && t >= until) {
        this.adhoc.delete(room.id);
        if (!this.bookings.some((b) => b.room_id === room.id && b.status === 'in_progress' && !b.no_show)) {
          room.occupied = false; room.people_count = 0; room.inCall = false; room.vacant_since = t;
          run('UPDATE rooms SET occupied = 0, people_count = 0, vacant_since = ? WHERE id = ?', t, room.id);
          roomChanges.push({ id: room.id, org_id: room.org_id, occupied: false, people_count: 0, inCall: false });
        }
      } else if (!until && !room.occupied && businessHours && chance(0.00012)) {
        this.adhoc.set(room.id, t + randInt(10, 40) * MIN);
        room.occupied = true; room.people_count = randInt(1, Math.max(1, Math.min(4, room.capacity || 4))); room.inCall = false;
        run('UPDATE rooms SET occupied = 1, people_count = ? WHERE id = ?', room.people_count, room.id);
        roomChanges.push({ id: room.id, org_id: room.org_id, occupied: true, people_count: room.people_count, inCall: false, adhoc: true });
      }
    }
  }

  roomDay(roomId, t, inc) {
    run(`INSERT INTO room_daily (room_id, date, meetings, booked_min, no_shows) VALUES (?,?,?,?,?)
         ON CONFLICT(room_id, date) DO UPDATE SET meetings = meetings + excluded.meetings, booked_min = booked_min + excluded.booked_min, no_shows = no_shows + excluded.no_shows`,
    roomId, dayKey(t), inc.meetings || 0, inc.booked_min || 0, inc.no_shows || 0);
  }

  persist(statusChanges) {
    const t = now();
    tx(() => {
      for (const dev of this.devices.values()) {
        if (dev.status !== 'online' && !statusChanges.some((c) => c.dev === dev) && !dev._dirty) continue;
        run('UPDATE devices SET status = ?, status_since = ?, fault = ?, power = ?, state = ?, firmware = ?, last_seen = ? WHERE id = ?',
          dev.status, dev.status_since ?? t, dev.fault ?? null, dev.power, dev.state, dev.firmware, dev.last_seen ?? null, dev.id);
        dev._dirty = false;
      }
    });
  }

  persistOne(dev) {
    run('UPDATE devices SET status = ?, status_since = ?, fault = ?, power = ?, state = ?, firmware = ?, config = ?, last_seen = ? WHERE id = ?',
      dev.status, dev.status_since ?? now(), dev.fault ?? null, dev.power, dev.state, dev.firmware, dev.config, dev.last_seen ?? null, dev.id);
    broadcastFiltered('devices', [liveView(dev)], (it) => it.org_id);
  }

  flushDaily(t) {
    const date = dayKey(t);
    tx(() => {
      for (const [id, a] of this.daily) {
        if (!a.sampled_s && !a.energy_wh) continue;
        run(`INSERT INTO device_daily (device_id, date, on_s, energy_wh, online_s, sampled_s) VALUES (?,?,?,?,?,?)
             ON CONFLICT(device_id, date) DO UPDATE SET on_s = on_s + excluded.on_s, energy_wh = energy_wh + excluded.energy_wh,
             online_s = online_s + excluded.online_s, sampled_s = sampled_s + excluded.sampled_s`,
        id, date, Math.round(a.on_s), round(a.energy_wh, 3), Math.round(a.online_s), Math.round(a.sampled_s));
      }
      for (const [id, a] of this.roomAcc) {
        run(`INSERT INTO room_daily (room_id, date, occupied_min, peak_people) VALUES (?,?,?,?)
             ON CONFLICT(room_id, date) DO UPDATE SET occupied_min = occupied_min + excluded.occupied_min, peak_people = MAX(peak_people, excluded.peak_people)`,
        id, date, round(a.occ_s / 60, 2), a.peak);
      }
    });
    this.daily.clear();
    this.roomAcc.clear();
  }

  writeMetrics(t) {
    tx(() => {
      for (const dev of this.devices.values()) {
        if (dev.status !== 'online') continue;
        const cat = CATEGORIES[dev.category];
        if (!cat) continue;
        for (const m of cat.telemetry) {
          if (!m.chart) continue;
          const v = dev.state[m.key];
          if (typeof v === 'number') run('INSERT INTO metrics (device_id, ts, key, value) VALUES (?,?,?,?)', dev.id, t, m.key, v);
        }
      }
    });
  }

  prune(t) {
    run('DELETE FROM metrics WHERE ts < ?', t - 3 * 24 * HOUR);
    run('DELETE FROM device_events WHERE ts < ?', t - 60 * 24 * HOUR);
    run('DELETE FROM notifications WHERE created_at < ?', t - 14 * 24 * HOUR);
  }

  logEvent(dev, type, message, actor) {
    run('INSERT INTO device_events (device_id, room_id, org_id, ts, type, message, actor) VALUES (?,?,?,?,?,?,?)',
      dev.id, dev.room_id, dev.org_id, now(), type, message, actor || 'system');
  }

  // ---------------- control ----------------
  command(deviceId, name, params = {}, actor = 'system') {
    const dev = this.devices.get(Number(deviceId));
    if (!dev) throw new Error('Device not found');
    const cat = CATEGORIES[dev.category];
    if (!cat) throw new Error('Unsupported device category');
    if (dev.status === 'offline') throw new Error(`${dev.name} is unreachable (offline)`);
    if (dev.status === 'rebooting') throw new Error(`${dev.name} is rebooting`);
    if (dev.status === 'updating') throw new Error(`${dev.name} is applying a firmware update`);
    const known = commandsFor(dev.category, dev.driver).find((c) => c.name === name);
    const internal = ['power_on', 'power_off', 'wake', 'standby', 'set_scene', 'reboot'].includes(name);
    if (!known && !internal) throw new Error(`Command "${name}" is not supported by ${dev.manufacturer} ${dev.model}`);
    for (const p of known?.params || []) {
      if (params[p.name] == null || params[p.name] === '') throw new Error(`Missing parameter: ${p.label}`);
      if (p.type === 'enum' && !p.options.includes(String(params[p.name]))) throw new Error(`Invalid ${p.label}: ${params[p.name]}`);
    }
    let message;
    if (name === 'reboot') {
      dev.status = 'rebooting';
      dev.status_since = now();
      dev.rebootUntil = now() + randInt(15, 35) * 1000;
      message = 'Reboot initiated';
    } else {
      message = cat.command?.(dev, name, params, this);
      if (message === undefined && (name === 'power_on' || name === 'power_off') && cat.powerable) {
        dev.power = name === 'power_on' ? 'on' : 'off';
        message = `Powered ${dev.power}`;
      }
      if (message === undefined) throw new Error(`Command "${name}" is not supported`);
    }
    if (cat.powerable && dev.state.power_w !== undefined) {
      try { cat.tick(dev, { dt: 0.001, hour: new Date().getHours(), ambient: 21, occupied: !!this.rooms.get(dev.room_id)?.occupied }, this); } catch { /* ignore */ }
    }
    this.logEvent(dev, 'command', `${known?.label || name}${Object.keys(params).length ? ' ' + JSON.stringify(params) : ''} → ${message}`, actor);
    this.persistOne(dev);
    emit('device.command', { device: dev, command: name, params, actor, message });
    return { ok: true, message, device: liveView(dev) };
  }

  /** Power a whole room on/off (displays, projectors, codecs, amps, PCs, lighting). */
  roomPower(roomId, on, actor = 'system', { quiet = false } = {}) {
    const results = [];
    for (const dev of this.devices.values()) {
      if (dev.room_id !== Number(roomId)) continue;
      let name = null;
      let params = {};
      switch (dev.category) {
        case 'display': case 'projector': case 'amplifier': name = on ? 'power_on' : 'power_off'; break;
        case 'codec': name = on ? 'wake' : 'standby'; break;
        case 'pc': name = on ? 'wake' : null; break;
        case 'lighting': name = 'set_scene'; params = { scene: on ? 'Meeting' : 'Off' }; break;
        default: break;
      }
      if (!name) continue;
      if (dev.status !== 'online') { results.push({ device_id: dev.id, name: dev.name, ok: false, message: `Skipped (${dev.status})` }); continue; }
      if (dev.power === (on ? 'on' : 'off') && dev.category !== 'lighting') { results.push({ device_id: dev.id, name: dev.name, ok: true, message: 'Already ' + dev.power }); continue; }
      try {
        if (quiet) {
          const cat = CATEGORIES[dev.category];
          cat.command(dev, name, params, this);
          dev._dirty = true;
          results.push({ device_id: dev.id, name: dev.name, ok: true });
        } else {
          const r = this.command(dev.id, name, params, actor);
          results.push({ device_id: dev.id, name: dev.name, ok: true, message: r.message });
        }
      } catch (e) {
        results.push({ device_id: dev.id, name: dev.name, ok: false, message: e.message });
      }
    }
    return results;
  }

  /** Called by PDU outlet control: removes or restores power to the attached device. */
  outletPower(deviceId, on) {
    const dev = deviceId ? this.devices.get(deviceId) : null;
    if (!dev) return;
    const t = now();
    if (!on) {
      if (dev.status !== 'offline') { this.logEvent(dev, 'power', 'Mains power removed at PDU outlet', 'system'); }
      dev._prevFault = dev.fault;
      dev.status = 'offline';
      dev.fault = 'outlet_off';
      dev.status_since = t;
      if (CATEGORIES[dev.category]?.powerable) dev.power = 'off';
    } else {
      const prior = dev._prevFault;
      dev.fault = prior === 'network' ? 'network' : prior === 'hung' && chance(0.15) ? 'hung' : null;
      dev.status = 'rebooting';
      dev.status_since = t;
      dev.rebootUntil = t + randInt(18, 35) * 1000;
      this.logEvent(dev, 'power', 'Mains power restored at PDU outlet — device booting', 'system');
    }
    dev._dirty = true;
    this.persistOne(dev);
  }

  /** PoE-powered devices can be power-cycled from the room's network switch. */
  findPoeSwitch(deviceId) {
    const dev = this.devices.get(deviceId);
    if (!dev || !POE_CATEGORIES.has(dev.category)) return null;
    for (const sw of this.devices.values()) {
      if (sw.category === 'network_switch' && sw.room_id === dev.room_id) return { switch: sw, port: (deviceId % 24) + 1 };
    }
    return null;
  }

  poeCycle(deviceId, actor = 'system') {
    const p = this.findPoeSwitch(deviceId);
    if (!p) throw new Error('No PoE switch found for device');
    if (p.switch.status !== 'online') throw new Error(`${p.switch.name} is ${p.switch.status}`);
    this.command(p.switch.id, 'poe_cycle', { port: p.port }, actor);
    this.outletPower(deviceId, false);
    setTimeout(() => this.outletPower(deviceId, true), 4000);
    return p;
  }

  /** Locate the PDU outlet feeding a device, if any. */
  findOutlet(deviceId) {
    for (const dev of this.devices.values()) {
      if (dev.category !== 'pdu') continue;
      const o = (dev.state.outlets || []).find((x) => x.device_id === deviceId);
      if (o) return { pdu: dev, outlet: o };
    }
    return null;
  }

  live(id) {
    const dev = this.devices.get(Number(id));
    return dev ? liveView(dev) : null;
  }
}

function faultLabel(f) {
  return { hung: 'not responding', network: 'network unreachable', outlet_off: 'no mains power', gateway: 'gateway down' }[f] || f;
}

export function liveView(dev) {
  return { id: dev.id, room_id: dev.room_id, org_id: dev.org_id, status: dev.status, power: dev.power, fault: dev.fault, state: dev.state, firmware: dev.firmware, last_seen: dev.last_seen, status_since: dev.status_since };
}

export const sim = new Simulator();
