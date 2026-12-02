// Outbound notifications and integrations (in-app, email/SMS relays, Slack, Teams, webhooks, ITSM).
import crypto from 'node:crypto';
import { all, get, run, insert, parse, update } from '../lib/db.js';
import { broadcast } from '../lib/http.js';
import { now, randInt } from '../lib/util.js';

export const INTEGRATION_TYPES = {
  servicenow: { label: 'ServiceNow', group: 'ITSM / Ticketing', fields: ['instance_url', 'username', 'password', 'assignment_group'], itsm: true, prefix: 'INC' },
  jira: { label: 'Jira Service Management', group: 'ITSM / Ticketing', fields: ['base_url', 'email', 'api_token', 'project_key'], itsm: true, prefix: 'AVS-' },
  zendesk: { label: 'Zendesk', group: 'ITSM / Ticketing', fields: ['subdomain', 'email', 'api_token'], itsm: true, prefix: '#' },
  freshservice: { label: 'Freshservice', group: 'ITSM / Ticketing', fields: ['domain', 'api_key'], itsm: true, prefix: 'INC-' },
  slack: { label: 'Slack', group: 'Notifications', fields: ['webhook_url', 'channel'] },
  teams: { label: 'Microsoft Teams', group: 'Notifications', fields: ['webhook_url'] },
  email: { label: 'Email (HTTP relay)', group: 'Notifications', fields: ['relay_url', 'from_address', 'default_to'] },
  sms: { label: 'SMS (HTTP relay)', group: 'Notifications', fields: ['relay_url', 'default_to'] },
  webhook: { label: 'Generic Webhook', group: 'Notifications', fields: ['url', 'secret'] },
  m365_calendar: { label: 'Microsoft 365 Calendar', group: 'Calendars & Rooms', fields: ['tenant_id', 'client_id', 'client_secret'] },
  google_calendar: { label: 'Google Workspace Calendar', group: 'Calendars & Rooms', fields: ['service_account_json', 'domain'] },
  teams_rooms: { label: 'Microsoft Teams Rooms Pro', group: 'UC Platforms', fields: ['tenant_id', 'client_id', 'client_secret'] },
  zoom_rooms: { label: 'Zoom Rooms', group: 'UC Platforms', fields: ['account_id', 'client_id', 'client_secret'] },
  webex: { label: 'Webex Control Hub', group: 'UC Platforms', fields: ['org_id', 'access_token'] },
  poly_lens: { label: 'Poly Lens', group: 'UC Platforms', fields: ['client_id', 'client_secret'] },
  logitech_sync: { label: 'Logitech Sync', group: 'UC Platforms', fields: ['org_id', 'certificate'] },
  azure_ad: { label: 'Microsoft Entra ID (SSO)', group: 'Identity', fields: ['tenant_id', 'client_id'] },
};

export const SECRET_FIELDS = ['password', 'api_token', 'api_key', 'client_secret', 'secret', 'access_token', 'service_account_json', 'certificate'];

export function findIntegration(type, orgId) {
  const rows = parse(all('SELECT * FROM integrations WHERE type = ? AND enabled = 1 AND (org_id IS NULL OR org_id = ?) ORDER BY org_id IS NULL', type, orgId ?? -1), 'config');
  return rows[0] || null;
}

function record(orgId, integration, channel, target, subject, body, status, response) {
  insert('outbox', { org_id: orgId ?? null, integration_id: integration?.id ?? null, channel, target: target ?? null, subject: subject ?? null,
    body: body ?? null, status, response: response ? String(response).slice(0, 2000) : null, created_at: now() });
  if (integration) update('integrations', integration.id, { last_status: status, last_message: response ? String(response).slice(0, 300) : status, last_used_at: now() });
}

async function postJson(url, payload, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'RoomOps/1.0', ...headers },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000),
  });
  const text = await res.text().catch(() => '');
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
  return { status: res.status, text };
}

/** Send a notification on a channel. Never throws; delivery outcome is recorded in the outbox. */
export async function notify({ orgId = null, channel = 'in_app', to, subject, body, link, severity = 'info' }) {
  try {
    if (channel === 'in_app') {
      const id = insert('notifications', { org_id: orgId, title: subject, body, link: link || null, severity, created_at: now() });
      broadcast('notification', { id, org_id: orgId, title: subject, body, link, severity, created_at: now() }, orgId);
      return { ok: true };
    }
    const integ = findIntegration(channel, orgId);
    if (!integ) {
      record(orgId, null, channel, to, subject, body, 'skipped', `No enabled ${channel} integration configured`);
      return { ok: false, message: `No ${channel} integration enabled` };
    }
    const cfg = integ.config || {};
    if (cfg.mode === 'simulate') {
      record(orgId, integ, channel, to || cfg.channel || cfg.default_to, subject, body, 'simulated', 'Demo mode: message recorded, not sent');
      return { ok: true, simulated: true };
    }
    let r;
    if (channel === 'slack') r = await postJson(cfg.webhook_url, { text: `*${subject}*\n${body}${link ? `\n${link}` : ''}`, channel: cfg.channel || undefined });
    else if (channel === 'teams') r = await postJson(cfg.webhook_url, { text: `**${subject}**\n\n${body}` });
    else if (channel === 'email' || channel === 'sms') {
      if (!cfg.relay_url) throw new Error('relay_url not configured');
      r = await postJson(cfg.relay_url, { to: to || cfg.default_to, from: cfg.from_address, subject, body, channel });
    } else if (channel === 'webhook') {
      const payload = { event: 'notification', subject, body, severity, link, org_id: orgId, sent_at: new Date().toISOString() };
      const sig = cfg.secret ? crypto.createHmac('sha256', cfg.secret).update(JSON.stringify(payload)).digest('hex') : undefined;
      r = await postJson(cfg.url, payload, sig ? { 'X-RoomOps-Signature': `sha256=${sig}` } : {});
    } else throw new Error(`Unsupported channel ${channel}`);
    record(orgId, integ, channel, to || cfg.channel || cfg.default_to, subject, body, 'sent', `HTTP ${r.status}`);
    return { ok: true };
  } catch (e) {
    record(orgId, null, channel, to, subject, body, 'failed', e.message);
    return { ok: false, message: e.message };
  }
}

/** Push a ticket to every enabled ITSM integration for its org. */
export async function syncTicketExternal(ticket) {
  for (const [type, def] of Object.entries(INTEGRATION_TYPES)) {
    if (!def.itsm) continue;
    const integ = findIntegration(type, ticket.org_id);
    if (!integ) continue;
    const cfg = integ.config || {};
    try {
      let ref;
      if (cfg.mode === 'simulate') {
        ref = def.prefix + String(randInt(10000, 99999)).padStart(type === 'servicenow' ? 7 : 5, '0');
        record(ticket.org_id, integ, type, cfg.instance_url || cfg.base_url || type, ticket.title, ticket.description, 'simulated', `Demo mode: created ${ref}`);
      } else {
        const { url, headers, payload } = itsmRequest(type, cfg, ticket);
        const r = await postJson(url, payload, headers);
        let body = {};
        try { body = JSON.parse(r.text); } catch { /* ignore */ }
        ref = body?.result?.number || body?.key || body?.ticket?.id || body?.ticket?.display_id || body?.id || `${def.prefix}${ticket.id}`;
        record(ticket.org_id, integ, type, url, ticket.title, ticket.description, 'sent', `Created ${ref}`);
      }
      update('tickets', ticket.id, { external_system: def.label, external_ref: String(ref), updated_at: now() });
      broadcast('ticket', { id: ticket.id, external_ref: String(ref) }, ticket.org_id);
      return;
    } catch (e) {
      record(ticket.org_id, integ, type, null, ticket.title, null, 'failed', e.message);
    }
  }
}

function basic(u, p) { return 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64'); }
function itsmRequest(type, cfg, t) {
  const urgency = { critical: 1, high: 2, medium: 3, low: 4 }[t.priority] || 3;
  switch (type) {
    case 'servicenow':
      return { url: `${cfg.instance_url.replace(/\/$/, '')}/api/now/table/incident`, headers: { Authorization: basic(cfg.username, cfg.password) },
        payload: { short_description: t.title, description: t.description, urgency, impact: urgency, category: 'AV / Collaboration', assignment_group: cfg.assignment_group, correlation_id: t.number } };
    case 'jira':
      return { url: `${cfg.base_url.replace(/\/$/, '')}/rest/api/3/issue`, headers: { Authorization: basic(cfg.email, cfg.api_token) },
        payload: { fields: { project: { key: cfg.project_key }, summary: t.title, issuetype: { name: 'Incident' }, description: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: t.description || t.title }] }] } } } };
    case 'zendesk':
      return { url: `https://${cfg.subdomain}.zendesk.com/api/v2/tickets.json`, headers: { Authorization: basic(`${cfg.email}/token`, cfg.api_token) },
        payload: { ticket: { subject: t.title, comment: { body: t.description || t.title }, priority: t.priority === 'critical' ? 'urgent' : t.priority } } };
    case 'freshservice':
      return { url: `https://${cfg.domain}/api/v2/tickets`, headers: { Authorization: basic(cfg.api_key, 'X') },
        payload: { subject: t.title, description: t.description || t.title, priority: 5 - urgency, status: 2, email: 'roomops@localhost' } };
    default: throw new Error('Unknown ITSM type');
  }
}

/** Send a test message through an integration. */
export async function testIntegration(integ) {
  const def = INTEGRATION_TYPES[integ.type];
  if (!def) return { ok: false, message: 'Unknown integration type' };
  const cfg = integ.config || {};
  if (cfg.mode === 'simulate') { record(integ.org_id, integ, integ.type, null, 'Test', 'Connection test', 'simulated', 'Demo mode: test recorded'); return { ok: true, message: 'Demo mode — connection simulated successfully' }; }
  try {
    if (['slack', 'teams'].includes(integ.type)) {
      if (!cfg.webhook_url) throw new Error('webhook_url is required');
      await postJson(cfg.webhook_url, { text: 'RoomOps test notification ✅' });
    } else if (integ.type === 'webhook') {
      if (!cfg.url) throw new Error('url is required');
      await postJson(cfg.url, { event: 'test', sent_at: new Date().toISOString() });
    } else if (['email', 'sms'].includes(integ.type)) {
      if (!cfg.relay_url) throw new Error('relay_url is required');
      await postJson(cfg.relay_url, { to: cfg.default_to, subject: 'RoomOps test', body: 'Connection test' });
    } else {
      const missing = def.fields.filter((f) => !cfg[f]);
      if (missing.length) throw new Error(`Missing: ${missing.join(', ')}`);
      record(integ.org_id, integ, integ.type, null, 'Test', 'Credentials saved', 'ok', 'Configuration validated (live connection is established on first sync)');
      return { ok: true, message: 'Configuration validated' };
    }
    record(integ.org_id, integ, integ.type, null, 'Test', 'Connection test', 'sent', 'Test delivered');
    return { ok: true, message: 'Test delivered' };
  } catch (e) {
    record(integ.org_id, integ, integ.type, null, 'Test', 'Connection test', 'failed', e.message);
    return { ok: false, message: e.message };
  }
}

export function maskConfig(cfg) {
  const out = { ...(cfg || {}) };
  for (const k of SECRET_FIELDS) if (out[k]) out[k] = '••••••••';
  return out;
}
export { get };
