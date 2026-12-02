// Service-provider portfolio: health of every customer at a glance.
import { api, scope, connectStream } from '../api.js';
import { html, icon, fmt, pageHeader, healthBadge, meter, kpi, empty } from '../ui.js';

export default {
  async render(el, ctx) {
    const orgs = await api.get('/organizations');
    const tot = orgs.reduce((a, o) => ({ rooms: a.rooms + o.rooms, devices: a.devices + o.devices, alerts: a.alerts + o.open_alerts, tickets: a.tickets + o.open_tickets, breached: a.breached + o.sla_breached, waiting: a.waiting + o.support_waiting }), { rooms: 0, devices: 0, alerts: 0, tickets: 0, breached: 0, waiting: 0 });
    el.innerHTML = String(html`${pageHeader('Customer portfolio', `${orgs.length} customers under management`)}
      <div class="kpis">${kpi({ label: 'Rooms managed', value: fmt.num(tot.rooms), ic: 'door' })}${kpi({ label: 'Devices monitored', value: fmt.num(tot.devices), ic: 'monitor' })}
        ${kpi({ label: 'Open alerts', value: tot.alerts, ic: 'bell' })}${kpi({ label: 'Open tickets', value: tot.tickets, sub: tot.breached ? `${tot.breached} past SLA` : 'All within SLA', ic: 'ticket' })}${kpi({ label: 'Users waiting', value: tot.waiting, ic: 'headset', tone: tot.waiting ? 'warning' : undefined })}</div>
      <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(340px,1fr))">${orgs.map((o) => html`<div class="card">
        <div class="card-head"><h3><span class="brand-mark" style="width:26px;height:26px;font-size:11px;background:${o.branding?.accent || 'var(--accent)'}">${o.name.slice(0, 2).toUpperCase()}</span>${o.name}</h3>${healthBadge(o.health)}</div>
        <div class="body"><div class="small muted">${o.industry} · ${fmt.label(o.sla_tier)} SLA · ${o.sites} site(s)</div>
          <div class="grid g3" style="margin:14px 0;gap:8px">
            <div><div class="kpi-value" style="font-size:20px">${o.rooms}</div><div class="small muted">rooms</div></div>
            <div><div class="kpi-value" style="font-size:20px">${o.devices}</div><div class="small muted">devices</div></div>
            <div><div class="kpi-value" style="font-size:20px">${o.uptime_30d ?? '—'}%</div><div class="small muted">uptime 30d</div></div>
            <div><div class="kpi-value ${o.critical_alerts ? 'tone-text-critical' : ''}" style="font-size:20px">${o.open_alerts}</div><div class="small muted">alerts</div></div>
            <div><div class="kpi-value" style="font-size:20px">${o.open_tickets}</div><div class="small muted">tickets${o.sla_breached ? ` · ${o.sla_breached} late` : ''}</div></div>
            <div><div class="kpi-value ${o.offline ? 'tone-text-critical' : ''}" style="font-size:20px">${o.offline}</div><div class="small muted">offline</div></div>
          </div>
          <div class="small muted">Rooms meeting-ready</div><div class="row">${meter(o.rooms ? (o.rooms_ready / o.rooms) * 100 : 0, o.rooms_ready === o.rooms ? 'good' : 'warning')}<span class="small num">${o.rooms_ready}/${o.rooms}</span></div>
          <div class="row" style="margin-top:14px"><button class="btn sm primary" data-scope="${o.id}">${icon('arrow-right', 'sm')}Open customer view</button><span class="small muted">${o.contact_name || ''}</span></div>
        </div></div>`)}</div>${!orgs.length ? empty('No customers yet', 'layers') : ''}`);
    el.addEventListener('click', (e) => {
      const id = e.target.closest('[data-scope]')?.dataset.scope;
      if (!id) return;
      scope.org = Number(id);
      const sel = document.querySelector('#org-select');
      if (sel) sel.value = id;
      connectStream();
      location.hash = '#/';
    });
    void ctx;
  },
};
