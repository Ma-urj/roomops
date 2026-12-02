// API client, org scope, and the live event hub (Server-Sent Events).
const listeners = new Map();
export const live = { devices: new Map(), connected: false };

function storageGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function storageSet(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* ignore */ } }

export const scope = {
  get org() { const v = storageGet('roomops.org'); return v ? Number(v) : null; },
  set org(v) { storageSet('roomops.org', v ? String(v) : null); },
};

export class ApiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

async function request(method, path, body, query) {
  let url = '/api' + path;
  if (query) {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') sp.set(k, v);
    const qs = sp.toString();
    if (qs) url += (url.includes('?') ? '&' : '?') + qs;
  }
  const headers = { Accept: 'application/json' };
  if (scope.org) headers['X-Org-Id'] = String(scope.org);
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  let data = null;
  const text = await res.text();
  try { data = text ? JSON.parse(text) : null; } catch { data = { error: text }; }
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/auth/')) emit('unauthorized', {});
    throw new ApiError(res.status, data?.error || `Request failed (${res.status})`);
  }
  return data;
}

export const api = {
  get: (p, q) => request('GET', p, undefined, q),
  post: (p, b = {}) => request('POST', p, b),
  put: (p, b = {}) => request('PUT', p, b),
  del: (p) => request('DELETE', p),
  exportUrl: (dataset, q = {}) => {
    const sp = new URLSearchParams(q);
    if (scope.org) sp.set('org', scope.org);
    return `/api/export/${dataset}?${sp}`;
  },
};

// ---------- event hub ----------
export function on(type, fn) {
  if (!listeners.has(type)) listeners.set(type, new Set());
  listeners.get(type).add(fn);
  return () => listeners.get(type)?.delete(fn);
}
export function emit(type, data) {
  for (const fn of listeners.get(type) || []) { try { fn(data); } catch (e) { console.error(e); } }
}

let es = null;
const TYPES = ['hello', 'devices', 'alert', 'ticket', 'workflow_run', 'readiness', 'notification', 'support', 'support_message', 'room', 'booking', 'firmware_job'];
export function connectStream() {
  if (es) es.close();
  const url = '/api/stream' + (scope.org ? `?org=${scope.org}` : '');
  es = new EventSource(url);
  es.onopen = () => { live.connected = true; emit('connection', true); };
  es.onerror = () => { live.connected = false; emit('connection', false); };
  for (const t of TYPES) {
    es.addEventListener(t, (ev) => {
      let data;
      try { data = JSON.parse(ev.data); } catch { return; }
      if (t === 'devices') for (const d of data) live.devices.set(d.id, d);
      emit(t, data);
    });
  }
}
export function disconnectStream() { es?.close(); es = null; }
