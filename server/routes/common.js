import { get } from '../lib/db.js';
import { bad, notFound, forbidden } from '../lib/http.js';

export const int = (v, d = null) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };
export const flt = (v, d = null) => { const n = parseFloat(v); return Number.isFinite(n) ? n : d; };

export function required(body, fields) {
  const missing = fields.filter((f) => body[f] === undefined || body[f] === null || body[f] === '');
  if (missing.length) throw bad(`Missing required field(s): ${missing.join(', ')}`);
}

/** Ensure an entity row exists and is visible to the caller's organization. */
export function visible(ctx, row, what = 'Resource') {
  if (!row) throw notFound(what);
  if (ctx.user?.org_id && row.org_id != null && row.org_id !== ctx.user.org_id) throw notFound(what);
  return row;
}

/** Global (org_id NULL) records may only be changed by MSP-level users. */
export function canEdit(ctx, row) {
  if (ctx.user.org_id && row.org_id !== ctx.user.org_id) throw forbidden('This item is managed by your service provider');
}

/** WHERE fragment: rows in scope, optionally including global (NULL org) rows. */
export function orgFilter(ctx, col = 'org_id', includeGlobal = false) {
  if (ctx.org == null) return { sql: '', params: [] };
  return includeGlobal ? { sql: ` AND (${col} = ? OR ${col} IS NULL)`, params: [ctx.org] } : { sql: ` AND ${col} = ?`, params: [ctx.org] };
}

export function orgIdForCreate(ctx, bodyOrg) {
  if (ctx.user.org_id) return ctx.user.org_id;
  return bodyOrg != null && bodyOrg !== '' ? int(bodyOrg) : ctx.org ?? null;
}

export function roomOf(id) { return get('SELECT * FROM rooms WHERE id = ?', id); }

export function pickFields(body, fields) {
  const out = {};
  for (const f of fields) if (body[f] !== undefined) out[f] = body[f] === '' ? null : body[f];
  return out;
}
