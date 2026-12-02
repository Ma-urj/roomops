import crypto from 'node:crypto';

export const now = () => Date.now();
export const MIN = 60_000;
export const HOUR = 3_600_000;
export const DAY = 86_400_000;

export const rand = (a, b) => a + Math.random() * (b - a);
export const randInt = (a, b) => Math.floor(rand(a, b + 1));
export const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
export const chance = (p) => Math.random() < p;
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const round = (v, d = 1) => { const f = 10 ** d; return Math.round(v * f) / f; };
export const token = (bytes = 24) => crypto.randomBytes(bytes).toString('base64url');

/** Local calendar day key, e.g. 2026-12-01 */
export function dayKey(ts = Date.now()) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function startOfDay(ts = Date.now()) { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); }
export function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + n);
  return dayKey(d.getTime());
}

/** Deterministic pseudo-random 0..1 from a string/number seed. */
export function hash01(seed) {
  const h = crypto.createHash('md5').update(String(seed)).digest();
  return h.readUInt32BE(0) / 0xffffffff;
}

/** Render {{a.b}} placeholders from a context object. */
export function template(str, ctx) {
  if (typeof str !== 'string') return str;
  return str.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, keyPath) => {
    const v = keyPath.split('.').reduce((o, k) => (o == null ? undefined : o[k]), ctx);
    return v == null ? '' : String(v);
  });
}

export function csv(rows, columns) {
  const cols = columns || (rows[0] ? Object.keys(rows[0]) : []);
  const escCell = (v) => {
    if (v == null) return '';
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => escCell(r[c])).join(','))].join('\n');
}

export function compareValues(actual, op, expected) {
  let a = actual;
  let e = expected;
  if (e === 'true') e = true;
  else if (e === 'false') e = false;
  else if (e !== '' && e != null && !isNaN(Number(e)) && typeof a === 'number') e = Number(e);
  switch (op) {
    case '>': return a > e;
    case '>=': return a >= e;
    case '<': return a < e;
    case '<=': return a <= e;
    case '==': return a == e; // eslint-disable-line eqeqeq
    case '!=': return a != e; // eslint-disable-line eqeqeq
    case 'contains': return String(a ?? '').toLowerCase().includes(String(e).toLowerCase());
    default: return false;
  }
}

/** Minimal 5-field cron matcher: "m h dom mon dow" with *, n, a-b, a,b, and step forms. */
export function cronMatches(expr, date = new Date()) {
  if (!expr) return false;
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  const vals = [date.getMinutes(), date.getHours(), date.getDate(), date.getMonth() + 1, date.getDay()];
  const ranges = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];
  return parts.every((p, i) => fieldMatches(p, vals[i], ranges[i]));
}
function fieldMatches(field, value, [min, max]) {
  return field.split(',').some((part) => {
    let [rangePart, stepPart] = part.split('/');
    const step = stepPart ? parseInt(stepPart, 10) : 1;
    let lo = min;
    let hi = max;
    if (rangePart !== '*') {
      if (rangePart.includes('-')) [lo, hi] = rangePart.split('-').map(Number);
      else { lo = Number(rangePart); hi = stepPart ? max : lo; }
    }
    if (value < lo || value > hi) return false;
    return (value - lo) % step === 0;
  });
}

export function describeCron(expr) {
  if (!expr) return '';
  const p = expr.trim().split(/\s+/);
  if (p.length !== 5) return expr;
  const [m, h, dom, mon, dow] = p;
  const days = { '*': 'every day', '1-5': 'weekdays', '0,6': 'weekends', '6,0': 'weekends' };
  if (/^\d+$/.test(m) && /^\d+$/.test(h) && dom === '*' && mon === '*') {
    return `${days[dow] || 'on days ' + dow} at ${h.padStart(2, '0')}:${m.padStart(2, '0')}`;
  }
  if (m.startsWith('*/') && h === '*') return `every ${m.slice(2)} minutes`;
  return expr;
}

export function slugify(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
}

export function macAddress() {
  return Array.from({ length: 6 }, (_, i) => (i === 0 ? 0x02 : randInt(0, 255)).toString(16).padStart(2, '0')).join(':').toUpperCase();
}
