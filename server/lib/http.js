// Minimal dependency-free HTTP framework: routing, JSON bodies, static files, Server-Sent Events.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './db.js';

export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}
export const bad = (msg, d) => new HttpError(400, msg, d);
export const notFound = (what = 'Resource') => new HttpError(404, `${what} not found`);
export const forbidden = (msg = 'You do not have permission to perform this action') => new HttpError(403, msg);

const routes = [];
const ROLE_RANK = { viewer: 1, technician: 2, manager: 3, admin: 4 };
export const roleRank = (r) => ROLE_RANK[r] || 0;

/**
 * Register a route.
 * opts: { auth = true, role = 'viewer' (for GET) | 'technician' (default for writes) }
 */
export function route(method, pattern, opts, handler) {
  if (typeof opts === 'function') { handler = opts; opts = {}; }
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
  const role = opts.role || (method === 'GET' ? 'viewer' : 'technician');
  routes.push({ method, re, keys, handler, auth: opts.auth !== false, role, raw: !!opts.raw });
}
export const GET = (p, o, h) => route('GET', p, o, h);
export const POST = (p, o, h) => route('POST', p, o, h);
export const PUT = (p, o, h) => route('PUT', p, o, h);
export const PATCH = (p, o, h) => route('PATCH', p, o, h);
export const DEL = (p, o, h) => route('DELETE', p, o, h);

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.ico': 'image/x-icon', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.pdf': 'application/pdf', '.webmanifest': 'application/manifest+json',
};
export const mimeFor = (file) => MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';

export function sendJson(res, status, data) {
  if (res.headersSent) return;
  const body = JSON.stringify(data ?? null);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req, limit = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'Request body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export function parseCookies(req) {
  const out = {};
  const h = req.headers.cookie;
  if (!h) return out;
  for (const part of h.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

const PUBLIC_DIR = path.join(ROOT, 'public');

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end(); return true; }
  let target = file;
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    if (path.extname(rel)) return false; // missing asset
    target = path.join(PUBLIC_DIR, 'index.html'); // SPA fallback
  }
  const stat = fs.statSync(target);
  const etag = `W/"${stat.size}-${stat.mtimeMs}"`;
  if (req.headers['if-none-match'] === etag) { res.writeHead(304); res.end(); return true; }
  res.writeHead(200, { 'Content-Type': mimeFor(target), 'Content-Length': stat.size, ETag: etag, 'Cache-Control': 'no-cache' });
  if (req.method === 'HEAD') { res.end(); return true; }
  fs.createReadStream(target).pipe(res);
  return true;
}

/**
 * Create the request handler. `authenticate(req)` returns { user, apiKey } or null.
 * `scopeFor(user, req, query)` returns the organization scope id (or null for all).
 */
export function createHandler({ authenticate, scopeFor, onError }) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    const method = req.method;

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');

    if (!pathname.startsWith('/api/')) {
      if (method !== 'GET' && method !== 'HEAD') { res.writeHead(405); res.end(); return; }
      if (!serveStatic(req, res, pathname)) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); }
      return;
    }

    let match = null;
    let methodMismatch = false;
    for (const r of routes) {
      const m = r.re.exec(pathname);
      if (!m) continue;
      if (r.method !== method) { methodMismatch = true; continue; }
      match = { r, m };
      break;
    }
    if (!match) return sendJson(res, methodMismatch ? 405 : 404, { error: methodMismatch ? 'Method not allowed' : 'Endpoint not found' });

    const { r, m } = match;
    const params = {};
    r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
    const query = Object.fromEntries(url.searchParams.entries());
    const ctx = {
      req, res, method, path: pathname, params, query, body: {}, user: null, org: null,
      ip: req.socket.remoteAddress, cookies: parseCookies(req),
    };
    try {
      if (method !== 'GET' && method !== 'HEAD' && !r.raw) {
        const buf = await readBody(req);
        if (buf.length) {
          const ct = req.headers['content-type'] || '';
          if (ct.includes('application/json')) {
            try { ctx.body = JSON.parse(buf.toString('utf8')); } catch { throw bad('Invalid JSON body'); }
          } else {
            ctx.rawBody = buf;
            try { ctx.body = JSON.parse(buf.toString('utf8')); } catch { ctx.body = {}; }
          }
        }
      }
      const auth = authenticate(req, ctx);
      if (auth) { ctx.user = auth.user; ctx.apiKey = auth.apiKey; }
      if (r.auth) {
        if (!ctx.user) throw new HttpError(401, 'Authentication required');
        if (roleRank(ctx.user.role) < roleRank(r.role)) throw forbidden(`This action requires the ${r.role} role or higher`);
      }
      if (ctx.user) ctx.org = scopeFor(ctx.user, req, query);
      const result = await r.handler(ctx);
      if (!res.headersSent && !ctx.streaming) sendJson(res, 200, result === undefined ? { ok: true } : result);
    } catch (err) {
      const status = err.status || 500;
      if (status >= 500) onError?.(err, ctx);
      sendJson(res, status, { error: err.message || 'Internal error', details: err.details });
    }
  };
}

// ---------------- Server-Sent Events ----------------
const clients = new Set();

export function openStream(ctx) {
  const { res, req } = ctx;
  ctx.streaming = true;
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(`retry: 3000\n\n`);
  const client = { res, user: ctx.user, org: ctx.org };
  clients.add(client);
  req.on('close', () => clients.delete(client));
  return client;
}

/** Broadcast an event. orgId null/undefined = everyone; otherwise clients scoped to that org or unscoped. */
export function broadcast(type, data, orgId = null) {
  if (!clients.size) return;
  const payload = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) {
    if (orgId != null && c.org != null && c.org !== orgId) continue;
    try { c.res.write(payload); } catch { clients.delete(c); }
  }
}

/** Broadcast with a per-client filter function (used for large batched device updates). */
export function broadcastFiltered(type, items, orgOf) {
  if (!clients.size || !items.length) return;
  let allPayload = null;
  for (const c of clients) {
    let payload;
    if (c.org == null) {
      allPayload ??= `event: ${type}\ndata: ${JSON.stringify(items)}\n\n`;
      payload = allPayload;
    } else {
      const mine = items.filter((it) => orgOf(it) === c.org);
      if (!mine.length) continue;
      payload = `event: ${type}\ndata: ${JSON.stringify(mine)}\n\n`;
    }
    try { c.res.write(payload); } catch { clients.delete(c); }
  }
}

setInterval(() => {
  for (const c of clients) {
    try { c.res.write(`: ping\n\n`); } catch { clients.delete(c); }
  }
}, 25_000).unref();

export const clientCount = () => clients.size;
