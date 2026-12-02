// App shell: authentication, navigation, routing, org scope, live events, search, notifications.
import { api, scope, on, connectStream, disconnectStream, live } from './api.js';
import { html, raw, icon, esc, $, $$, fmt, toast, debounce, modal, formModal } from './ui.js';
import { hydrateCharts, hideTip } from './charts.js';

export const state = { me: null, page: null, cleanup: [] };

const ROUTES = [
  ['/', 'dashboard'], ['/portfolio', 'portfolio'],
  ['/rooms', 'rooms'], ['/rooms/:id', 'room'],
  ['/devices', 'devices'], ['/devices/:id', 'device'],
  ['/locations', 'locations'], ['/schedule', 'schedule'],
  ['/alerts', 'alerts'], ['/alerts/:id', 'alert'],
  ['/tickets', 'tickets'], ['/tickets/:id', 'ticket'],
  ['/support', 'support'], ['/support/:id', 'support'],
  ['/readiness', 'readiness'],
  ['/automation', 'automation'], ['/automation/:id', 'workflow'],
  ['/firmware', 'firmware'], ['/analytics', 'analytics'], ['/insights', 'insights'],
  ['/drivers', 'drivers'], ['/drivers/:id', 'drivers'], ['/integrations', 'integrations'], ['/admin', 'admin'],
];

const NAV = [
  { group: 'Overview', items: [['/', 'Dashboard', 'grid'], ['/portfolio', 'Customer Portfolio', 'layers', (me) => !me.user.org_id]] },
  { group: 'Estate', items: [['/rooms', 'Rooms', 'door'], ['/devices', 'Devices & Assets', 'monitor'], ['/locations', 'Sites & Gateways', 'building'], ['/schedule', 'Schedule', 'calendar']] },
  { group: 'Operations', items: [['/alerts', 'Alerts', 'bell', null, 'alerts'], ['/tickets', 'Service Desk', 'ticket', null, 'tickets'], ['/support', 'Remote Support', 'headset', null, 'support'], ['/readiness', 'Room Readiness', 'shield']] },
  { group: 'Automation', items: [['/automation', 'Workflows', 'zap'], ['/firmware', 'Firmware & Config', 'chip']] },
  { group: 'Intelligence', items: [['/analytics', 'Analytics', 'chart'], ['/insights', 'Insights & Assistant', 'sparkles']] },
  { group: 'Configuration', items: [['/drivers', 'Driver Library', 'book'], ['/integrations', 'Integrations', 'link'], ['/admin', 'Administration', 'settings']] },
];

const can = (role) => ({ viewer: 1, technician: 2, manager: 3, admin: 4 }[state.me?.user.role] || 0) >= ({ viewer: 1, technician: 2, manager: 3, admin: 4 }[role] || 0);
export { can };

function parseHash() {
  const h = location.hash.slice(1) || '/';
  const [path, qs] = h.split('?');
  const query = Object.fromEntries(new URLSearchParams(qs || ''));
  for (const [pattern, page] of ROUTES) {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
    const m = re.exec(path);
    if (m) {
      const params = {};
      keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
      return { page, params, query, path };
    }
  }
  return { page: 'notfound', params: {}, query, path };
}

// ---------------- boot ----------------
async function boot() {
  applyTheme();
  on('unauthorized', () => { if (state.me) { state.me = null; disconnectStream(); renderLogin(); } });
  try {
    state.me = await api.get('/me');
  } catch {
    return renderLogin();
  }
  startApp();
}

async function startApp() {
  if (state.me.user.org_id) scope.org = null;
  else if (scope.org && !state.me.orgs.some((o) => o.id === scope.org)) scope.org = null;
  applyBranding();
  renderShell();
  connectStream();
  wireLive();
  window.addEventListener('hashchange', route);
  await route();
  refreshCounts();
}

function applyBranding() {
  const b = state.me.branding;
  document.documentElement.style.setProperty('--accent', b.accent || '#5b6cff');
  document.title = b.product_name || 'RoomOps';
}

function applyTheme() {
  let t = null;
  try { t = localStorage.getItem('roomops.theme'); } catch { /* ignore */ }
  if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme;
}
function toggleTheme() {
  const cur = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('roomops.theme', next); } catch { /* ignore */ }
  route();
}

// ---------------- login ----------------
function renderLogin(err) {
  document.title = 'Sign in · RoomOps';
  const demo = [
    ['admin@roomops.local', 'Platform admin', 'All customers · full access'],
    ['tech@roomops.local', 'NOC technician', 'All customers · operate'],
    ['manager@northwind.example', 'Customer manager', 'Northwind only · configure'],
    ['viewer@contoso.example', 'Read-only viewer', 'Contoso only · view'],
  ];
  $('#root').innerHTML = String(html`<div class="login-wrap">
    <section class="login-hero">
      <div class="brand" style="padding:0"><div class="brand-mark">RO</div><div>RoomOps<small style="color:#aab">AV & workspace operations</small></div></div>
      <div>
        <h1>Every room, every device, one console.</h1>
        <ul>
          <li>Real-time monitoring & remote control for any AV/UC device</li>
          <li>Self-healing workflow automation and smart scheduling</li>
          <li>Automated room-readiness testing before every meeting</li>
          <li>Asset lifecycle, firmware & configuration management</li>
          <li>Remote support, service desk and ITSM integrations</li>
          <li>Utilization, energy, performance analytics & ROI</li>
        </ul>
      </div>
      <div class="small" style="color:#99a">Demo environment with simulated devices.</div>
    </section>
    <section class="login-form">
      <form class="login-card" id="login-form">
        <div><h2>Sign in</h2><p class="muted">Use your organization account.</p></div>
        <div class="field"><label for="email">Email</label><input id="email" name="email" type="email" autocomplete="username" required></div>
        <div class="field"><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required></div>
        <div class="err" id="login-err">${err || ''}</div>
        <button class="btn primary" type="submit">Sign in</button>
        <hr style="margin:6px 0">
        <div class="small muted">Demo accounts (password <code>demo1234</code>)</div>
        <div class="demo-accounts">${demo.map(([e, t, s]) => html`<button type="button" class="btn" data-demo="${e}"><strong>${t}</strong><small>${s}</small></button>`)}</div>
      </form>
    </section></div>`);
  const form = $('#login-form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      await api.post('/auth/login', { email: form.email.value, password: form.password.value });
      state.me = await api.get('/me');
      if (!location.hash || location.hash === '#/login') location.hash = '#/';
      startApp();
    } catch (ex) {
      $('#login-err').textContent = ex.message;
    } finally { btn.disabled = false; }
  });
  form.querySelectorAll('[data-demo]').forEach((b) => b.addEventListener('click', () => { form.email.value = b.dataset.demo; form.password.value = 'demo1234'; form.requestSubmit(); }));
}

// ---------------- shell ----------------
function renderShell() {
  const me = state.me;
  const initials = me.user.name.split(' ').map((p) => p[0]).slice(0, 2).join('');
  $('#root').innerHTML = String(html`<div class="app" id="app">
    <aside class="sidebar" aria-label="Main navigation">
      <div class="brand"><div class="brand-mark">${(me.branding.product_name || 'RO').split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase()}</div><div>${me.branding.product_name}<small>${me.user.org_id ? me.orgs[0]?.name : 'Service provider console'}</small></div></div>
      <nav class="nav">${NAV.map((g) => html`<div class="nav-group"><div class="nav-group-title">${g.group}</div>
        ${g.items.filter(([, , , cond]) => !cond || cond(me)).map(([href, label, ic, , badge]) => html`<a href="#${href}" data-nav="${href}">${icon(ic)}<span>${label}</span>${badge ? html`<span class="nav-badge hidden" data-badge="${badge}"></span>` : ''}</a>`)}</div>`)}</nav>
      <div class="sidebar-foot"><span class="live-dot" id="live-dot"></span><span id="live-text">Connecting…</span></div>
    </aside>
    <div class="main">
      <header class="topbar">
        <button class="icon-btn menu-btn" id="menu-btn" aria-label="Open navigation">${icon('menu')}</button>
        ${me.user.org_id ? '' : html`<label class="org-switch row"><span class="muted small lbl">Customer</span><select id="org-select" aria-label="Customer scope"><option value="">All customers</option>${me.orgs.map((o) => html`<option value="${o.id}" ${scope.org === o.id ? raw('selected') : ''}>${o.name}</option>`)}</select></label>`}
        <div class="search-box"><input id="global-search" type="search" placeholder="Search rooms, devices, tickets…" aria-label="Search" autocomplete="off">${icon('search')}<kbd>Ctrl K</kbd><div class="search-results hidden" id="search-results"></div></div>
        <div class="spacer"></div>
        <div style="position:relative"><button class="icon-btn" id="notif-btn" aria-label="Notifications">${icon('bell')}<span class="pip hidden" id="notif-pip"></span></button><div class="dropdown notif-panel hidden" id="notif-panel"></div></div>
        <button class="icon-btn" id="theme-btn" aria-label="Toggle theme">${icon('moon')}</button>
        <div style="position:relative"><button class="user-chip" id="user-btn"><span class="avatar">${initials}</span><span class="uname">${me.user.name}</span>${icon('chevron-down', 'sm')}</button>
          <div class="dropdown hidden" id="user-menu">
            <div style="padding:8px 10px"><strong>${me.user.name}</strong><div class="small muted">${me.user.email}</div><div class="small muted">${fmt.label(me.user.role)}${me.user.org_id ? ` · ${me.orgs[0]?.name}` : ' · Service provider'}</div></div>
            <hr style="margin:6px 0"><button class="item" data-act="profile">${icon('user')}My account</button>
            <a href="#/admin?tab=apikeys">${icon('key')}API keys</a>
            <button class="item" data-act="logout">${icon('logout')}Sign out</button>
          </div></div>
      </header>
      <main class="content" id="page" tabindex="-1"></main>
    </div></div>`);

  $('#menu-btn').onclick = () => $('#app').classList.toggle('nav-open');
  $('.nav').addEventListener('click', () => $('#app').classList.remove('nav-open'));
  $('#theme-btn').onclick = toggleTheme;
  $('#org-select')?.addEventListener('change', (e) => { scope.org = e.target.value ? Number(e.target.value) : null; connectStream(); route(); refreshCounts(); });
  const userMenu = $('#user-menu');
  $('#user-btn').onclick = (e) => { e.stopPropagation(); userMenu.classList.toggle('hidden'); $('#notif-panel').classList.add('hidden'); };
  userMenu.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'logout') { await api.post('/auth/logout'); state.me = null; disconnectStream(); location.hash = '#/'; renderLogin(); }
    if (act === 'profile') profileDialog();
    userMenu.classList.add('hidden');
  });
  $('#notif-btn').onclick = (e) => { e.stopPropagation(); toggleNotifications(); };
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#user-menu,#user-btn')) userMenu.classList.add('hidden');
    if (!e.target.closest('#notif-panel,#notif-btn')) $('#notif-panel')?.classList.add('hidden');
    if (!e.target.closest('.search-box')) $('#search-results')?.classList.add('hidden');
  });
  wireSearch();
  updateLive(live.connected);
  if (state.me.unread) setPip(state.me.unread);
}

async function profileDialog() {
  const u = state.me.user;
  await formModal({
    title: 'My account',
    fields: [
      { name: 'name', label: 'Name', required: true }, { name: 'title', label: 'Job title' }, { name: 'phone', label: 'Phone' },
      { name: 'current_password', label: 'Current password', type: 'password', autocomplete: 'current-password' },
      { name: 'new_password', label: 'New password', type: 'password', autocomplete: 'new-password', help: 'Leave blank to keep your password.' },
    ],
    values: u,
    onSubmit: async (v) => {
      if (!v.new_password) { delete v.new_password; delete v.current_password; }
      const r = await api.put('/me', v);
      state.me.user = { ...state.me.user, ...r };
      toast('Account updated', 'success');
    },
  });
}

function setPip(n) {
  const pip = $('#notif-pip');
  if (!pip) return;
  pip.textContent = n > 9 ? '9+' : n;
  pip.classList.toggle('hidden', !n);
}
async function toggleNotifications() {
  const panel = $('#notif-panel');
  if (!panel.classList.contains('hidden')) { panel.classList.add('hidden'); return; }
  $('#user-menu').classList.add('hidden');
  panel.classList.remove('hidden');
  panel.innerHTML = '<div class="empty">Loading…</div>';
  const { items, last_read } = await api.get('/notifications');
  panel.innerHTML = String(html`<div class="row between" style="padding:6px 10px"><strong>Notifications</strong><span class="small muted">${items.length} recent</span></div>
    ${items.length ? items.map((n) => html`<a class="notif ${n.created_at > last_read ? 'unread' : ''}" href="${n.link || '#/'}"><span class="sev-bar sev-${n.severity === 'critical' ? 'critical' : n.severity === 'major' ? 'major' : n.severity === 'warning' ? 'warning' : 'info'}"></span><div style="min-width:0"><div class="t">${n.title}</div><div class="b">${n.body || ''}</div><div class="small muted">${fmt.ago(n.created_at)}</div></div></a>`) : html`<div class="empty">You're all caught up.</div>`}`);
  api.post('/notifications/read').then(() => setPip(0));
}

function wireSearch() {
  const input = $('#global-search');
  const box = $('#search-results');
  let idx = -1;
  const run = debounce(async () => {
    const q = input.value.trim();
    if (q.length < 2) { box.classList.add('hidden'); return; }
    const r = await api.get('/search', { q });
    const groups = [
      ['Rooms', r.rooms.map((x) => [`#/rooms/${x.id}`, 'door', x.name, fmt.label(x.type)])],
      ['Devices', r.devices.map((x) => [`#/devices/${x.id}`, 'monitor', x.name, `${x.manufacturer} ${x.model} · ${x.status}`])],
      ['Tickets', r.tickets.map((x) => [`#/tickets/${x.id}`, 'ticket', `${x.number} ${x.title}`, fmt.label(x.status)])],
      ['Alerts', r.alerts.map((x) => [`#/alerts/${x.id}`, 'bell', x.title, x.severity])],
    ].filter(([, items]) => items.length);
    box.innerHTML = groups.length ? String(html`${groups.map(([g, items]) => html`<h5>${g}</h5>${items.map(([href, ic, t, s]) => html`<a href="${href}">${icon(ic, 'sm')}<span style="min-width:0"><div>${t}</div><div class="small muted">${s}</div></span></a>`)}`)}`) : '<div class="empty">No matches</div>';
    box.classList.remove('hidden');
    idx = -1;
  }, 200);
  input.addEventListener('input', run);
  input.addEventListener('keydown', (e) => {
    const links = $$('a', box);
    if (e.key === 'ArrowDown') { idx = Math.min(links.length - 1, idx + 1); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { idx = Math.max(0, idx - 1); e.preventDefault(); }
    else if (e.key === 'Enter' && links[Math.max(0, idx)]) { location.hash = links[Math.max(0, idx)].getAttribute('href'); box.classList.add('hidden'); input.blur(); return; }
    else if (e.key === 'Escape') { box.classList.add('hidden'); input.blur(); return; }
    links.forEach((l, i) => l.classList.toggle('on', i === idx));
  });
  box.addEventListener('click', () => { box.classList.add('hidden'); input.value = ''; });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); input.focus(); input.select(); }
  });
}

function updateLive(ok) {
  $('#live-dot')?.classList.toggle('on', ok);
  const t = $('#live-text');
  if (t) t.textContent = ok ? 'Live — receiving telemetry' : 'Reconnecting…';
}

const refreshCounts = debounce(async () => {
  if (!state.me) return;
  try {
    const [a, s, t] = await Promise.all([api.get('/alerts/counts'), api.get('/support/sessions'), api.get('/tickets', { limit: 500 })]);
    const set = (k, n, hot) => { const el = $(`[data-badge="${k}"]`); if (!el) return; el.textContent = n; el.classList.toggle('hidden', !n); el.classList.toggle('hot', !!hot); };
    set('alerts', a.total, a.critical > 0);
    const waiting = s.filter((x) => x.status === 'waiting').length;
    set('support', waiting || s.length, waiting > 0);
    set('tickets', t.length, false);
  } catch { /* ignore */ }
}, 800);
export { refreshCounts };

function wireLive() {
  on('connection', updateLive);
  on('alert', (a) => {
    refreshCounts();
    if (a.raised && ['critical', 'major'].includes(a.severity)) toast(`${a.severity === 'critical' ? 'Critical' : 'Major'} alert: ${a.title}`, a.severity === 'critical' ? 'error' : 'warning', 5000);
  });
  on('ticket', () => refreshCounts());
  on('support', (s) => { refreshCounts(); if (s.created) toast(`Help requested in ${s.room_name || 'a room'}`, 'warning', 6000); });
  on('notification', () => { const pip = $('#notif-pip'); const n = (parseInt(pip?.textContent, 10) || 0) + 1; setPip(n); });
}

// ---------------- router ----------------
const pageCache = {};
async function loadPage(name) {
  if (!pageCache[name]) pageCache[name] = import(`./pages/${name}.js`).then((m) => m.default);
  return pageCache[name];
}

let routeSeq = 0;
async function route() {
  if (!state.me) return;
  const r = parseHash();
  const seq = ++routeSeq;
  hideTip();
  for (const fn of state.cleanup) { try { fn(); } catch { /* ignore */ } }
  state.cleanup = [];
  $$('[data-nav]').forEach((a) => {
    const href = a.dataset.nav;
    a.classList.toggle('active', href === '/' ? r.path === '/' : r.path === href || r.path.startsWith(href + '/'));
  });
  const el = $('#page');
  if (!el) return;
  if (r.page === 'notfound') { el.innerHTML = String(html`<div class="empty">${icon('search', 'lg')}<p>Page not found.</p><a class="btn" href="#/">Go to dashboard</a></div>`); return; }
  let page;
  try { page = await loadPage(r.page); } catch (e) { el.innerHTML = `<div class="callout bad">Failed to load page: ${esc(e.message)}</div>`; return; }
  if (seq !== routeSeq) return;
  const ac = new AbortController();
  const ctx = {
    ...r, me: state.me, can, signal: ac.signal,
    on: (type, fn) => { const off = on(type, fn); state.cleanup.push(off); return off; },
    every: (ms, fn) => { const id = setInterval(fn, ms); state.cleanup.push(() => clearInterval(id)); },
    refresh: () => route(),
    hydrate: (root = el) => hydrateCharts(root),
  };
  state.cleanup.push(() => ac.abort());
  const sameView = state.page === `${r.page}:${JSON.stringify(r.params)}`;
  if (!sameView) { el.innerHTML = '<div class="empty" style="padding-top:12vh"><span class="spin"></span></div>'; window.scrollTo(0, 0); }
  state.page = `${r.page}:${JSON.stringify(r.params)}`;
  try {
    await page.render(el, ctx);
    if (seq === routeSeq) hydrateCharts(el);
  } catch (e) {
    console.error(e);
    if (seq === routeSeq) el.innerHTML = String(html`<div class="callout bad"><strong>Something went wrong.</strong> ${e.message}</div>`);
  }
}

boot();
