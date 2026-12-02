// Predictive insights, recommendations and the Ops Assistant.
import { api } from '../api.js';
import { html, icon, fmt, pageHeader, catIcon, empty, md, toast, CAT_LABEL } from '../ui.js';

export default {
  async render(el, ctx) {
    const [ins, chat] = await Promise.all([api.get('/insights'), api.get('/assistant')]);
    const levelTone = { high: 'critical', medium: 'warning', low: 'info' };
    el.innerHTML = String(html`${pageHeader('Insights & assistant', 'Predictive maintenance, optimization opportunities and an AI assistant that knows your estate')}
      <div class="grid" style="grid-template-columns:minmax(0,1.4fr) minmax(0,1fr)">
        <div class="stack">
          <div class="card"><div class="card-head"><h3>${icon('sparkles', 'sm')}Recommendations</h3><span class="sub">${ins.recommendations.length}</span></div><div class="body" style="padding:4px 0">
            ${ins.recommendations.length ? ins.recommendations.map((r) => html`<a class="rec" href="${r.link}"><span class="sev-bar sev-${r.severity === 'major' ? 'major' : r.severity}"></span><div style="flex:1;min-width:0"><div class="row between"><strong>${r.title}</strong><span class="cat-pill">${r.type}</span></div><div class="small sec">${r.detail}</div></div></a>`) : empty('No recommendations right now', 'check-circle')}</div></div>
          <div class="card"><div class="card-head"><h3>${icon('activity', 'sm')}Failure risk forecast</h3><span class="sub">${ins.risk.length} devices scored ≥ 15</span></div>
            <div class="table-wrap"><table class="table"><thead><tr><th>Device</th><th>Risk</th><th>Why</th><th>Forecast</th><th>Recommended action</th></tr></thead><tbody>
              ${ins.risk.slice(0, 40).map((d) => html`<tr class="link" data-href="#/devices/${d.device_id}"><td><div class="row" style="gap:8px">${catIcon(d.category, 'sm')}<div><div class="cell-main"><a href="#/devices/${d.device_id}">${d.name}</a></div><div class="cell-sub">${d.manufacturer} ${d.model}</div></div></div></td>
                <td><span class="score-ring tone-${levelTone[d.level]}">${d.score}</span></td><td class="small">${d.reasons.join(' · ')}</td><td class="small">${d.forecast ? `${d.forecast.label}: ~${d.forecast.days} days` : '—'}</td><td class="small">${d.recommendation}</td></tr>`)}</tbody></table></div>
            ${!ins.risk.length ? empty('No at-risk devices', 'check-circle') : ''}</div>
        </div>
        <div class="card chat" style="position:sticky;top:72px;max-height:calc(100vh - 100px)"><div class="card-head"><h3>${icon('sparkles', 'sm')}Ops Assistant</h3><div class="row"><span class="badge ${chat.ai ? 'tone-accent' : 'tone-neutral'} subtle">${chat.ai ? 'Claude' : 'Built-in'}</span><button class="btn xs ghost" data-clear title="Clear conversation">${icon('trash', 'xs')}</button></div></div>
          <div class="chat-log" id="log">${chat.messages.length ? chat.messages.map(msg) : html`<div class="msg system">Ask about rooms, devices, alerts, energy or utilization. ${chat.ai ? '' : 'Set ANTHROPIC_API_KEY on the server to enable the Claude-powered assistant.'}</div>`}</div>
          <div style="padding:0 10px 8px" class="quick-qs">${['Which rooms aren\'t ready?', 'What\'s offline right now?', 'Which devices are likely to fail?', 'How much energy did we use this month?', 'Least used rooms?', 'Open tickets past SLA?'].map((q) => html`<button class="btn xs" data-q="${q}">${q}</button>`)}</div>
          <form class="chat-input" id="ask" onsubmit="return false"><input name="q" placeholder="Ask the assistant…" autocomplete="off" aria-label="Ask the assistant"><button class="btn primary" type="submit">${icon('send', 'sm')}</button></form></div>
      </div>`);
    const log = el.querySelector('#log');
    log.scrollTop = log.scrollHeight;
    const ask = async (q) => {
      if (!q.trim()) return;
      log.insertAdjacentHTML('beforeend', String(msg({ role: 'user', content: q })));
      const pending = document.createElement('div');
      pending.className = 'msg'; pending.innerHTML = '<span class="spin"></span> Thinking…';
      log.appendChild(pending); log.scrollTop = log.scrollHeight;
      try {
        const r = await api.post('/assistant', { message: q });
        pending.outerHTML = String(msg({ role: 'assistant', content: r.reply, tools: r.tools }));
      } catch (ex) { pending.remove(); toast(ex.message, 'error'); }
      log.scrollTop = log.scrollHeight;
    };
    el.querySelector('#ask').addEventListener('submit', (e) => { const i = e.target.q; ask(i.value); i.value = ''; });
    el.addEventListener('click', async (e) => {
      const q = e.target.closest('[data-q]')?.dataset.q;
      if (q) ask(q);
      if (e.target.closest('[data-clear]')) { await api.del('/assistant'); ctx.refresh(); }
      const tr = e.target.closest('tr[data-href]');
      if (tr && !e.target.closest('a')) location.hash = tr.dataset.href;
    });
    void CAT_LABEL; void fmt;
  },
};

function msg(m) {
  if (m.role === 'user') return html`<div class="msg tech"><div class="who">You</div>${m.content}</div>`;
  return html`<div class="msg assistant-msg"><div class="who">Assistant${m.tools?.length ? ` · used ${[...new Set(m.tools)].join(', ')}` : ''}</div>${md(m.content)}</div>`;
}
