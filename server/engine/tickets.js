// Service desk ticket creation (shared by API, alert rules, workflows, remote support).
import { insert, update, get, getSetting } from '../lib/db.js';
import { broadcast } from '../lib/http.js';
import { emit } from '../lib/bus.js';
import { now, HOUR } from '../lib/util.js';
import { syncTicketExternal } from './notify.js';

export const SLA_HOURS_DEFAULT = { critical: 4, high: 8, medium: 24, low: 72 };

export function createTicket({ orgId, roomId = null, deviceId = null, alertId = null, title, description = '', priority = 'medium',
  source = 'manual', requester = 'system', category = 'Incident', assigneeId = null }) {
  const t = now();
  const sla = { ...SLA_HOURS_DEFAULT, ...(getSetting('sla_hours', {}) || {}) };
  const id = insert('tickets', {
    org_id: orgId ?? null, room_id: roomId, device_id: deviceId, alert_id: alertId, title, description, priority,
    status: 'new', category, source, assignee_id: assigneeId, requester, sla_due: t + (sla[priority] || 24) * HOUR,
    created_at: t, updated_at: t,
  });
  const number = 'RO-' + String(10000 + id);
  update('tickets', id, { number });
  if (alertId) update('alerts', alertId, { ticket_id: id, updated_at: t });
  const ticket = get('SELECT * FROM tickets WHERE id = ?', id);
  broadcast('ticket', { id, created: true, number, title, priority, org_id: ticket.org_id }, ticket.org_id);
  emit('ticket.created', { ticket });
  syncTicketExternal(ticket).catch(() => {});
  return ticket;
}
