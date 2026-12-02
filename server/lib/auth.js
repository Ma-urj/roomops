import crypto from 'node:crypto';
import { get, run, insert } from './db.js';
import { now, DAY } from './util.js';
import { forbidden } from './http.js';

export const SESSION_COOKIE = 'roomops_session';
const SESSION_TTL = 7 * DAY;

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pw), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
export function verifyPassword(pw, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const calc = crypto.scryptSync(String(pw), salt, 64);
  const want = Buffer.from(hash, 'hex');
  return want.length === calc.length && crypto.timingSafeEqual(calc, want);
}
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

export function createSession(userId, req) {
  const tok = crypto.randomBytes(32).toString('base64url');
  const t = now();
  run('INSERT INTO sessions (token, user_id, created_at, expires_at, ip, user_agent) VALUES (?,?,?,?,?,?)',
    sha256(tok), userId, t, t + SESSION_TTL, req.socket.remoteAddress, String(req.headers['user-agent'] || '').slice(0, 200));
  run('UPDATE users SET last_login = ? WHERE id = ?', t, userId);
  return tok;
}
export function destroySession(tok) {
  if (tok) run('DELETE FROM sessions WHERE token = ?', sha256(tok));
}
export function sessionCookie(tok, maxAgeS = SESSION_TTL / 1000) {
  return `${SESSION_COOKIE}=${encodeURIComponent(tok)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeS}`;
}

export function createApiKey(userId, name) {
  const raw = 'rk_' + crypto.randomBytes(24).toString('base64url');
  const id = insert('api_keys', { user_id: userId, name, prefix: raw.slice(0, 10), key_hash: sha256(raw), created_at: now() });
  return { id, key: raw, prefix: raw.slice(0, 10) };
}

const publicUser = (u) => u && ({
  id: u.id, org_id: u.org_id, name: u.name, email: u.email, role: u.role, title: u.title, phone: u.phone,
  notif_read_at: u.notif_read_at, preferences: safeJson(u.preferences), last_login: u.last_login,
});
const safeJson = (s) => { try { return JSON.parse(s || '{}'); } catch { return {}; } };
export { publicUser };

export function authenticate(req, ctx) {
  const authz = req.headers.authorization || '';
  if (authz.startsWith('Bearer rk_')) {
    const key = authz.slice(7).trim();
    const k = get('SELECT * FROM api_keys WHERE key_hash = ?', sha256(key));
    if (!k) return null;
    const u = get('SELECT * FROM users WHERE id = ? AND active = 1', k.user_id);
    if (!u) return null;
    run('UPDATE api_keys SET last_used_at = ? WHERE id = ?', now(), k.id);
    return { user: publicUser(u), apiKey: k.id };
  }
  const tok = ctx.cookies[SESSION_COOKIE];
  if (!tok) return null;
  const s = get('SELECT * FROM sessions WHERE token = ?', sha256(tok));
  if (!s || s.expires_at < now()) return null;
  const u = get('SELECT * FROM users WHERE id = ? AND active = 1', s.user_id);
  if (!u) return null;
  return { user: publicUser(u) };
}

/** Org-scoped users are locked to their organization; MSP/global users may pick one via X-Org-Id. */
export function scopeFor(user, req, query) {
  if (user.org_id) return user.org_id;
  const raw = req.headers['x-org-id'] || query.org;
  const id = parseInt(raw, 10);
  return Number.isFinite(id) && id > 0 ? id : null;
}

/** Throw unless the entity's org is visible within the request scope. */
export function assertScope(ctx, orgId) {
  if (ctx.user?.org_id && orgId !== ctx.user.org_id) throw forbidden('Not available in your organization');
}

/** SQL fragment restricting a table alias to the current org scope. */
export function scopeSql(ctx, col = 'org_id') {
  if (ctx.org == null) return { sql: '', params: [] };
  return { sql: ` AND ${col} = ?`, params: [ctx.org] };
}

export function audit(ctx, action, entityType, entityId, details) {
  insert('audit_log', {
    org_id: ctx?.org ?? null,
    user_id: ctx?.user?.id ?? null,
    actor: ctx?.user ? ctx.user.name + (ctx.apiKey ? ' (API key)' : '') : (ctx?.actor || 'system'),
    action, entity_type: entityType, entity_id: entityId ?? null,
    details: details == null ? null : (typeof details === 'string' ? details : JSON.stringify(details)),
    ip: ctx?.ip ?? null, ts: now(),
  });
}
