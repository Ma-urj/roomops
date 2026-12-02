// Ops Assistant: answers questions about the estate. Uses Claude (official Anthropic SDK, optional
// dependency) with read-only tools when credentials are configured; otherwise a built-in rule-based
// responder answers common questions from live data.
import { all, get } from '../lib/db.js';
import { now, DAY, MIN, dayKey, round } from '../lib/util.js';
import { sim } from './simulator.js';
import { deviceRisk, recommendations } from './insights.js';

const MODEL = process.env.ROOMOPS_AI_MODEL || 'claude-opus-5-5';
let clientPromise = null;

export function aiConfigured() {
  return !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ROOMOPS_AI === '1');
}

async function getClient() {
  if (!aiConfigured()) return null;
  clientPromise ??= import('@anthropic-ai/sdk')
    .then((m) => new m.default())
    .catch((e) => { console.warn('[assistant] @anthropic-ai/sdk not available:', e.message); return null; });
  return clientPromise;
}

// ---------------- read-only tools ----------------
const orgClause = (org, col = 'org_id') => (org ? { sql: ` AND ${col} = ?`, p: [org] } : { sql: '', p: [] });

const TOOL_IMPL = {
  get_estate_summary(_, org) {
    const o = orgClause(org);
    const devs = [...sim.devices.values()].filter((d) => !org || d.org_id === org);
    const rooms = all(`SELECT readiness_status, COUNT(*) n FROM rooms WHERE 1=1 ${o.sql} GROUP BY readiness_status`, ...o.p);
    const alerts = all(`SELECT severity, COUNT(*) n FROM alerts WHERE status != 'resolved' ${o.sql} GROUP BY severity`, ...o.p);
    const tickets = get(`SELECT COUNT(*) n FROM tickets WHERE status NOT IN ('resolved','closed') ${o.sql}`, ...o.p).n;
    return {
      rooms_by_readiness: Object.fromEntries(rooms.map((r) => [r.readiness_status || 'untested', r.n])),
      rooms_in_use: [...sim.rooms.values()].filter((r) => (!org || r.org_id === org) && r.occupied).length,
      devices_total: devs.length, devices_offline: devs.filter((d) => d.status === 'offline').length,
      open_alerts_by_severity: Object.fromEntries(alerts.map((a) => [a.severity, a.n])), open_tickets: tickets,
      support_waiting: get(`SELECT COUNT(*) n FROM support_sessions WHERE status = 'waiting' ${o.sql}`, ...o.p).n,
    };
  },
  list_open_alerts({ severity, limit = 15 }, org) {
    const o = orgClause(org, 'a.org_id');
    const p = [...o.p];
    let sql = `SELECT a.id, a.title, a.severity, a.status, a.message, a.created_at, r.name room FROM alerts a LEFT JOIN rooms r ON r.id = a.room_id WHERE a.status != 'resolved' ${o.sql}`;
    if (severity) { sql += ' AND a.severity = ?'; p.push(severity); }
    sql += ` ORDER BY CASE a.severity WHEN 'critical' THEN 0 WHEN 'major' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END, a.created_at DESC LIMIT ?`;
    p.push(Math.min(limit, 50));
    return all(sql, ...p).map((a) => ({ ...a, age_min: Math.round((now() - a.created_at) / MIN) }));
  },
  get_room_status({ room_name }, org) {
    const o = orgClause(org);
    const r = get(`SELECT * FROM rooms WHERE name LIKE ? ${o.sql} LIMIT 1`, `%${room_name}%`, ...o.p);
    if (!r) return { error: `No room matching "${room_name}"` };
    const live = sim.rooms.get(r.id) || {};
    const devices = [...sim.devices.values()].filter((d) => d.room_id === r.id).map((d) => ({ name: d.name, category: d.category, status: d.status, power: d.power, fault: d.fault }));
    const alerts = all(`SELECT title, severity FROM alerts WHERE room_id = ? AND status != 'resolved'`, r.id);
    const nextMeeting = get(`SELECT title, organizer, start_at FROM bookings WHERE room_id = ? AND start_at > ? AND status = 'scheduled' ORDER BY start_at LIMIT 1`, r.id, now());
    return { name: r.name, type: r.type, capacity: r.capacity, readiness: r.readiness_status, readiness_score: r.readiness_score, occupied: !!live.occupied, in_call: !!live.inCall,
      people: live.people_count || 0, devices, open_alerts: alerts, next_meeting: nextMeeting ? { ...nextMeeting, starts_in_min: Math.round((nextMeeting.start_at - now()) / MIN) } : null };
  },
  search_devices({ query, status, category }, org) {
    return [...sim.devices.values()].filter((d) => (!org || d.org_id === org)
      && (!status || d.status === status) && (!category || d.category === category)
      && (!query || `${d.name} ${d.manufacturer} ${d.model}`.toLowerCase().includes(String(query).toLowerCase())))
      .slice(0, 25).map((d) => ({ id: d.id, name: d.name, category: d.category, model: `${d.manufacturer} ${d.model}`, status: d.status, power: d.power, fault: d.fault, firmware: d.firmware }));
  },
  get_predictive_insights(_, org) {
    return { at_risk_devices: deviceRisk(org).slice(0, 10), recommendations: recommendations(org) };
  },
  get_energy_summary({ days = 30 }, org) {
    const o = orgClause(org, 'd.org_id');
    const from = dayKey(now() - days * DAY);
    const r = get(`SELECT SUM(dd.energy_wh) wh FROM device_daily dd JOIN devices d ON d.id = dd.device_id WHERE dd.date >= ? ${o.sql}`, from, ...o.p);
    const byCat = all(`SELECT d.category, ROUND(SUM(dd.energy_wh)/1000.0, 1) kwh FROM device_daily dd JOIN devices d ON d.id = dd.device_id WHERE dd.date >= ? ${o.sql} GROUP BY d.category ORDER BY kwh DESC LIMIT 6`, from, ...o.p);
    const left = [...sim.devices.values()].filter((d) => (!org || d.org_id === org) && ['display', 'projector'].includes(d.category) && d.power === 'on' && !sim.rooms.get(d.room_id)?.occupied).length;
    return { days, total_kwh: round((r?.wh || 0) / 1000, 1), top_categories: byCat, displays_on_in_empty_rooms_now: left };
  },
  get_utilization({ days = 30 }, org) {
    const o = orgClause(org, 'r.org_id');
    const rows = all(`SELECT r.name, r.type, r.capacity, SUM(rd.booked_min) booked, SUM(rd.no_shows) no_shows, SUM(rd.meetings) meetings FROM rooms r
                      LEFT JOIN room_daily rd ON rd.room_id = r.id AND rd.date >= ? WHERE 1=1 ${o.sql} GROUP BY r.id ORDER BY booked DESC`, dayKey(now() - days * DAY), ...o.p);
    const avail = days * (5 / 7) * 600;
    const withPct = rows.map((x) => ({ ...x, utilization_pct: round(((x.booked || 0) / avail) * 100, 1) }));
    return { most_used: withPct.slice(0, 5), least_used: withPct.slice(-5).reverse() };
  },
  list_open_tickets({ limit = 15 }, org) {
    const o = orgClause(org, 't.org_id');
    return all(`SELECT t.number, t.title, t.priority, t.status, t.sla_due, r.name room FROM tickets t LEFT JOIN rooms r ON r.id = t.room_id
                WHERE t.status NOT IN ('resolved','closed') ${o.sql} ORDER BY t.sla_due LIMIT ?`, ...o.p, Math.min(limit, 50))
      .map((t) => ({ ...t, sla_breached: t.sla_due < now() }));
  },
};

const TOOLS = [
  { name: 'get_estate_summary', description: 'Overall health of the AV estate: room readiness counts, rooms in use, devices offline, open alerts by severity, open tickets, support queue.', input_schema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'list_open_alerts', description: 'List currently open/acknowledged alerts, most severe first.', input_schema: { type: 'object', properties: { severity: { type: 'string', enum: ['critical', 'major', 'warning', 'info'] }, limit: { type: 'integer' } }, additionalProperties: false } },
  { name: 'get_room_status', description: 'Detailed live status of one room by (partial) name: devices, alerts, occupancy, readiness and next meeting.', input_schema: { type: 'object', properties: { room_name: { type: 'string' } }, required: ['room_name'], additionalProperties: false } },
  { name: 'search_devices', description: 'Find devices by text, status (online/offline/rebooting/updating) or category (display, projector, codec, camera, microphone, dsp, controller, touch_panel, pdu, pc, ...).', input_schema: { type: 'object', properties: { query: { type: 'string' }, status: { type: 'string' }, category: { type: 'string' } }, additionalProperties: false } },
  { name: 'get_predictive_insights', description: 'Devices at risk of failure with reasons and forecasts, plus operational recommendations (space, energy, reliability).', input_schema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'get_energy_summary', description: 'Energy consumption over N days and equipment currently wasting power.', input_schema: { type: 'object', properties: { days: { type: 'integer' } }, additionalProperties: false } },
  { name: 'get_utilization', description: 'Most and least used rooms over N days (booking utilization and no-shows).', input_schema: { type: 'object', properties: { days: { type: 'integer' } }, additionalProperties: false } },
  { name: 'list_open_tickets', description: 'Open service-desk tickets ordered by SLA due time.', input_schema: { type: 'object', properties: { limit: { type: 'integer' } }, additionalProperties: false } },
];

const SYSTEM = `You are the RoomOps Ops Assistant, embedded in an AV and workspace-technology operations console used by IT/AV technicians and managers.
Answer questions about rooms, devices, alerts, tickets, energy and utilization using the provided read-only tools; never invent device names or numbers.
Be concise and practical: lead with the answer, then the few facts that support it, then a recommended next step when useful.
You cannot change anything yourself; when an action is needed, tell the user where in the console to do it (e.g. Rooms → room → Control, Automation, Firmware).
Format with short Markdown lists. Times are relative to now.`;

/** Run one assistant turn. history: [{role, content}] plain-text prior turns. */
export async function ask(message, history, org) {
  const client = await getClient();
  if (!client) return { reply: ruleBased(message, org), mode: 'built-in' };

  const messages = [...history.slice(-10).map((m) => ({ role: m.role, content: m.content })), { role: 'user', content: message }];
  const used = [];
  for (let i = 0; i < 8; i++) {
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: SYSTEM,
      tools: TOOLS,
      messages,
    });
    if (response.stop_reason === 'refusal') {
      return { reply: 'The assistant could not answer that request. Try rephrasing it as a question about your rooms or devices.', mode: 'ai', model: response.model, tools: used };
    }
    if (response.stop_reason === 'pause_turn') { messages.push({ role: 'assistant', content: response.content }); continue; }
    const toolUses = response.content.filter((b) => b.type === 'tool_use');
    if (response.stop_reason !== 'tool_use' || !toolUses.length) {
      const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
      return { reply: text || '(no answer)', mode: 'ai', model: response.model, tools: used };
    }
    messages.push({ role: 'assistant', content: response.content });
    const results = toolUses.map((tu) => {
      used.push(tu.name);
      try {
        const impl = TOOL_IMPL[tu.name];
        if (!impl) throw new Error(`Unknown tool ${tu.name}`);
        return { type: 'tool_result', tool_use_id: tu.id, content: JSON.stringify(impl(tu.input || {}, org)) };
      } catch (e) {
        return { type: 'tool_result', tool_use_id: tu.id, content: e.message, is_error: true };
      }
    });
    messages.push({ role: 'user', content: results });
  }
  return { reply: 'I gathered a lot of data but ran out of steps — please narrow the question.', mode: 'ai', tools: used };
}

// ---------------- built-in responder ----------------
function ruleBased(msg, org) {
  const q = msg.toLowerCase();
  const T = TOOL_IMPL;
  const lines = [];
  const rooms = all(`SELECT id, name FROM rooms ${org ? 'WHERE org_id = ' + Number(org) : ''}`);
  const roomHit = rooms.filter((r) => q.includes(r.name.toLowerCase())).sort((a, b) => b.name.length - a.name.length)[0];
  if (roomHit) {
    const s = T.get_room_status({ room_name: roomHit.name }, org);
    lines.push(`**${s.name}** (${s.type}, ${s.capacity} seats) — readiness **${(s.readiness || 'untested').replace('_', ' ')}**${s.readiness_score != null ? ` (${s.readiness_score}%)` : ''}, ${s.occupied ? `in use by ${s.people}` : 'vacant'}${s.in_call ? ', in a call' : ''}.`);
    const bad = s.devices.filter((d) => d.status !== 'online');
    lines.push(bad.length ? `- Devices with issues: ${bad.map((d) => `${d.name} (${d.status}${d.fault ? `, ${d.fault}` : ''})`).join(', ')}` : `- All ${s.devices.length} devices online.`);
    if (s.open_alerts.length) lines.push(`- Open alerts: ${s.open_alerts.map((a) => `${a.title} [${a.severity}]`).join('; ')}`);
    if (s.next_meeting) {
      const m = s.next_meeting.starts_in_min;
      lines.push(`- Next meeting: "${s.next_meeting.title}" in ${m < 90 ? `${m} min` : `${round(m / 60, 1)} h`} (${s.next_meeting.organizer}).`);
    }
    return lines.join('\n');
  }
  if (/offline|down|unreachable/.test(q)) {
    const d = T.search_devices({ status: 'offline' }, org);
    return d.length ? `**${d.length} device(s) offline:**\n${d.map((x) => `- ${x.name} — ${x.model}${x.fault ? ` (${x.fault})` : ''}`).join('\n')}\n\nSelf-healing workflows will try a PDU power-cycle automatically; check **Automation → Runs** for results.` : 'No devices are offline right now. ✅';
  }
  if (/ready|readiness|meeting.?ready/.test(q)) {
    const r = all(`SELECT name, readiness_status, readiness_score FROM rooms WHERE readiness_status != 'ready' ${org ? 'AND org_id = ' + Number(org) : ''} ORDER BY readiness_score`);
    return r.length ? `**${r.length} room(s) are not fully ready:**\n${r.slice(0, 12).map((x) => `- ${x.name}: ${x.readiness_status.replace('_', ' ')} (${x.readiness_score}%)`).join('\n')}\n\nOpen **Room Readiness** to re-test or see failed checks.` : 'Every room passed its last readiness test. ✅';
  }
  if (/alert|incident|problem|issue/.test(q)) {
    const a = T.list_open_alerts({ limit: 10 }, org);
    return a.length ? `**${a.length >= 10 ? 'Top 10' : a.length} open alert(s):**\n${a.map((x) => `- [${x.severity}] ${x.title}${x.room ? ` — ${x.room}` : ''} (${x.age_min} min ago)`).join('\n')}` : 'No open alerts. ✅';
  }
  if (/energy|power|kwh|electric|carbon|co2/.test(q)) {
    const e = T.get_energy_summary({ days: 30 }, org);
    return `**Energy (last 30 days): ${e.total_kwh.toLocaleString()} kWh.**\n${e.top_categories.map((c) => `- ${c.category}: ${c.kwh} kWh`).join('\n')}\n\n${e.displays_on_in_empty_rooms_now} display(s)/projector(s) are on in empty rooms right now — the "Power down vacant rooms" workflow handles these.`;
  }
  if (/utili[sz]|busy|popular|least|most used|space|occupan/.test(q)) {
    const u = T.get_utilization({ days: 30 }, org);
    return `**Most used rooms (30 d):**\n${u.most_used.map((r) => `- ${r.name}: ${r.utilization_pct}%`).join('\n')}\n\n**Least used:**\n${u.least_used.map((r) => `- ${r.name}: ${r.utilization_pct}%`).join('\n')}`;
  }
  if (/risk|predict|fail|replace|lifecycle|maintenance/.test(q)) {
    const i = T.get_predictive_insights({}, org);
    return `**Devices most at risk:**\n${i.at_risk_devices.slice(0, 8).map((d) => `- ${d.name} — risk ${d.score} (${d.reasons.join('; ')}) → ${d.recommendation}`).join('\n')}`;
  }
  if (/ticket|sla|service desk/.test(q)) {
    const t = T.list_open_tickets({ limit: 10 }, org);
    return t.length ? `**Open tickets (by SLA):**\n${t.map((x) => `- ${x.number} [${x.priority}] ${x.title}${x.sla_breached ? ' ⚠️ SLA breached' : ''}`).join('\n')}` : 'No open tickets.';
  }
  const s = T.get_estate_summary({}, org);
  return `**Estate snapshot**\n- Rooms: ${Object.entries(s.rooms_by_readiness).map(([k, v]) => `${v} ${k.replace('_', ' ')}`).join(', ')} · ${s.rooms_in_use} in use\n- Devices: ${s.devices_total} total, ${s.devices_offline} offline\n- Open alerts: ${Object.entries(s.open_alerts_by_severity).map(([k, v]) => `${v} ${k}`).join(', ') || 'none'}\n- Open tickets: ${s.open_tickets} · Support queue: ${s.support_waiting}\n\nTry asking: *"Which rooms aren't ready?"*, *"What's offline?"*, *"Status of Rainier"*, *"Which devices are likely to fail?"*, *"How much energy did we use?"*\n\n_Built-in assistant mode. Set ANTHROPIC_API_KEY to enable the Claude-powered assistant._`;
}
