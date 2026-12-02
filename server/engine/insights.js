// Predictive maintenance & operational insights (rule-based scoring over alerts, telemetry, lifecycle).
import { all, getSetting } from '../lib/db.js';
import { now, DAY, round, dayKey } from '../lib/util.js';
import { sim } from './simulator.js';

export function deviceRisk(orgId = null) {
  const t = now();
  const since = t - 30 * DAY;
  const alertCounts = new Map();
  for (const r of all(`SELECT device_id, COUNT(*) n, SUM(CASE WHEN title LIKE '%offline%' OR title LIKE '%Offline%' THEN 1 ELSE 0 END) offline_n
                       FROM alerts WHERE device_id IS NOT NULL AND created_at >= ? GROUP BY device_id`, since)) {
    alertCounts.set(r.device_id, r);
  }
  const usage = new Map();
  for (const r of all(`SELECT device_id, AVG(on_s) avg_on FROM device_daily WHERE date >= ? GROUP BY device_id`, dayKey(t - 14 * DAY))) usage.set(r.device_id, r.avg_on / 3600);

  const out = [];
  for (const d of sim.devices.values()) {
    if (orgId && d.org_id !== orgId) continue;
    const reasons = [];
    let score = 0;
    const a = alertCounts.get(d.id);
    if (a?.n) {
      score += Math.min(35, a.n * 6);
      reasons.push(`${a.n} alert${a.n > 1 ? 's' : ''} in 30 days${a.offline_n ? ` (${a.offline_n} offline)` : ''}`);
    }
    if (d.status === 'offline') { score += 20; reasons.push('Currently offline'); }
    if (d.purchase_date && d.eol_date) {
      const start = new Date(d.purchase_date).getTime();
      const end = new Date(d.eol_date).getTime();
      const pct = (t - start) / (end - start);
      if (pct > 0.8) { score += Math.min(20, Math.round((pct - 0.8) * 100)); reasons.push(pct >= 1 ? 'Past end-of-life' : `${Math.round(pct * 100)}% through service life`); }
    }
    if (d.warranty_expiry && new Date(d.warranty_expiry).getTime() < t) { score += 6; reasons.push('Out of warranty'); }
    if (d.driver?.firmware_latest && d.firmware && d.firmware !== d.driver.firmware_latest) { score += 5; reasons.push('Firmware behind'); }
    const s = d.state || {};
    if (typeof s.temperature_c === 'number' && s.temperature_c > 60) { score += 12; reasons.push(`Running hot (${round(s.temperature_c)}°C)`); }
    let forecast = null;
    if (d.category === 'projector' && typeof s.lamp_hours === 'number') {
      const remaining = (s.lamp_life_h || 5000) - s.lamp_hours;
      const perDay = Math.max(0.5, usage.get(d.id) || 3);
      const days = Math.max(0, Math.round(remaining / perDay));
      forecast = { label: 'Lamp/light source end of life', days, date: dayKey(t + days * DAY) };
      if (s.lamp_pct > 85) { score += Math.round((s.lamp_pct - 85) * 2); reasons.push(`Lamp ${Math.round(s.lamp_pct)}% used — ~${days} days left`); }
    }
    if (typeof s.battery_pct === 'number' && s.battery_pct < 25) { score += 8; reasons.push(`Battery low (${Math.round(s.battery_pct)}%)`); }
    if (typeof s.disk_pct === 'number' && s.disk_pct > 85) { score += 10; reasons.push(`Disk ${Math.round(s.disk_pct)}% full`); forecast ??= { label: 'Disk full', days: Math.round((99 - s.disk_pct) / 0.05), date: null }; }
    if (typeof s.memory_pct === 'number' && s.memory_pct > 88) { score += 8; reasons.push(`Memory ${Math.round(s.memory_pct)}% (possible leak)`); }
    if (s.registered === false) { score += 10; reasons.push('Not registered to cloud service'); }
    score = Math.min(100, score);
    if (score >= 15) {
      out.push({ device_id: d.id, name: d.name, category: d.category, room_id: d.room_id, org_id: d.org_id, manufacturer: d.manufacturer, model: d.model,
        score, level: score >= 60 ? 'high' : score >= 35 ? 'medium' : 'low', reasons, forecast, recommendation: recommend(d, reasons) });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}

function recommend(d, reasons) {
  const r = reasons.join(' ');
  if (r.includes('Past end-of-life')) return 'Plan replacement in next refresh cycle';
  if (r.includes('Lamp')) return 'Order replacement lamp and schedule swap';
  if (r.includes('Disk')) return 'Run "Clear temp files" or extend storage';
  if (r.includes('Memory')) return 'Schedule a nightly reboot workflow';
  if (r.includes('Running hot')) return 'Inspect ventilation / clean filters';
  if (r.includes('offline')) return 'Enable PDU self-healing and inspect cabling';
  if (r.includes('Battery')) return 'Return microphone to charger';
  if (r.includes('Firmware')) return 'Schedule firmware rollout';
  if (r.includes('warranty')) return 'Renew support contract or budget replacement';
  return 'Monitor';
}

export function recommendations(orgId = null) {
  const t = now();
  const recs = [];
  const orgSql = orgId ? ' AND r.org_id = ?' : '';
  const p = orgId ? [orgId] : [];
  const from = dayKey(t - 30 * DAY);
  const businessMin = 22 * 10 * 60;

  const util = all(`SELECT r.id, r.name, r.type, r.capacity, COALESCE(SUM(d.booked_min),0) booked, COALESCE(SUM(d.occupied_min),0) occupied,
                    COALESCE(SUM(d.no_shows),0) no_shows, COALESCE(SUM(d.meetings),0) meetings, COALESCE(MAX(d.peak_people),0) peak
                    FROM rooms r LEFT JOIN room_daily d ON d.room_id = r.id AND d.date >= ? WHERE 1=1 ${orgSql} GROUP BY r.id`, from, ...p);
  const low = util.filter((u) => u.booked / businessMin < 0.12);
  if (low.length) recs.push({ type: 'space', severity: 'info', title: `${low.length} room(s) under 12% utilized`, detail: `Consider repurposing or downsizing: ${low.slice(0, 5).map((u) => u.name).join(', ')}${low.length > 5 ? '…' : ''}`, link: '#/analytics?tab=utilization' });
  const noShow = util.filter((u) => u.meetings + u.no_shows >= 8 && u.no_shows / (u.meetings + u.no_shows) > 0.2);
  if (noShow.length) recs.push({ type: 'space', severity: 'warning', title: `High no-show rate in ${noShow.length} room(s)`, detail: 'Enable automatic release of unattended bookings after 10 minutes to free capacity.', link: '#/analytics?tab=utilization' });
  const over = util.filter((u) => u.peak > (u.capacity || 99));
  if (over.length) recs.push({ type: 'space', severity: 'warning', title: `${over.length} room(s) exceeded capacity`, detail: over.slice(0, 5).map((u) => `${u.name} (peak ${u.peak}/${u.capacity})`).join(', '), link: '#/rooms' });

  const leftOn = [...sim.devices.values()].filter((d) => (!orgId || d.org_id === orgId) && ['display', 'projector'].includes(d.category) && d.power === 'on' && !sim.rooms.get(d.room_id)?.occupied);
  if (leftOn.length) {
    const kwh = leftOn.reduce((s, d) => s + (d.driver?.power_on_w || 200), 0) / 1000;
    const cost = Number(getSetting('energy_cost_kwh', 0.16));
    recs.push({ type: 'energy', severity: 'warning', title: `${leftOn.length} display(s)/projector(s) on in empty rooms`, detail: `Wasting ~${round(kwh, 2)} kW right now (≈ $${round(kwh * cost * 24 * 365 / 3, 0)}/yr if typical). Enable the "Power down vacant rooms" workflow.`, link: '#/automation' });
  }
  const repeat = all(`SELECT a.device_id, d.name, COUNT(*) n FROM alerts a JOIN devices d ON d.id = a.device_id WHERE a.created_at >= ? ${orgId ? 'AND a.org_id = ?' : ''}
                      GROUP BY a.device_id HAVING n >= 4 ORDER BY n DESC LIMIT 5`, t - 14 * DAY, ...p);
  if (repeat.length) recs.push({ type: 'reliability', severity: 'major', title: `${repeat.length} repeat-offender device(s)`, detail: repeat.map((r) => `${r.name} (${r.n} alerts/14d)`).join(', ') + ' — root-cause rather than re-fix.', link: '#/insights' });
  const fwBehind = [...sim.devices.values()].filter((d) => (!orgId || d.org_id === orgId) && d.driver?.firmware_latest && d.firmware !== d.driver.firmware_latest).length;
  if (fwBehind) recs.push({ type: 'security', severity: 'info', title: `${fwBehind} device(s) not on latest firmware`, detail: 'Schedule an after-hours rollout from Firmware management.', link: '#/firmware' });
  const noSelfHeal = all(`SELECT COUNT(*) n FROM workflows WHERE enabled = 1 AND category = 'self-healing' ${orgId ? 'AND (org_id IS NULL OR org_id = ?)' : ''}`, ...p)[0].n;
  if (!noSelfHeal) recs.push({ type: 'reliability', severity: 'warning', title: 'No self-healing workflows enabled', detail: 'Add a PDU power-cycle workflow for offline displays and codecs to cut truck rolls.', link: '#/automation' });
  return recs;
}
