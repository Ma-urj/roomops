// Room control panel (touch screens / tablets / kiosk browsers). Authenticated by the room's private panel token.
import { html, raw, esc } from './ui.js';

const token = new URLSearchParams(location.search).get('t');
const app = document.getElementById('app');
let data = null;
let session = null;
let busy = false;

const api = async (path, body) => {
  const res = await fetch(`/api/panel/${encodeURIComponent(token)}${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || 'Request failed');
  return j;
};
const toast = (m) => { const t = document.getElementById('toast'); t.textContent = m; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 2200); };
const time = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const byCat = (c) => data.devices.filter((d) => d.category === c);
const cmdOf = (d, name) => d?.commands.find((c) => c.name === name);

async function load() {
  try {
    data = await api('');
    if (data.support) session = data.support;
    draw();
  } catch (e) {
    app.className = 'err';
    app.innerHTML = String(html`<div><h2>Panel not available</h2><p>${e.message}. Ask your AV team for a new panel link.</p></div>`);
  }
}

function draw() {
  if (busy) return;
  const L = { show_schedule: true, show_volume: true, show_sources: true, show_camera: true, show_lighting: true, show_help: true, theme: 'dark', ...data.layout };
  document.documentElement.dataset.theme = L.theme === 'light' ? 'light' : 'dark';
  document.documentElement.style.setProperty('--accent', L.accent || data.branding.accent || '#5b6cff');
  document.title = `${data.room.name} · Panel`;
  const r = data.room;
  const display = byCat('display')[0] || byCat('projector')[0];
  const inputCmd = cmdOf(display, 'set_input');
  const dsp = byCat('dsp')[0];
  const volDev = dsp || display;
  const vol = volDev ? (volDev.state.master_volume ?? volDev.state.volume ?? 50) : null;
  const muted = volDev ? !!volDev.state.mute : false;
  const codec = byCat('codec')[0];
  const mic = byCat('microphone')[0];
  const micMuted = codec ? codec.state.mic_mute : mic ? mic.state.mute : false;
  const camera = byCat('camera')[0];
  const presetCmd = cmdOf(camera, 'recall_preset');
  const lights = byCat('lighting')[0];
  const sceneCmd = cmdOf(lights, 'set_scene');
  const shades = byCat('shades')[0];
  const roomOn = data.devices.some((d) => ['display', 'projector'].includes(d.category) && d.power === 'on');
  const offline = data.devices.filter((d) => d.status === 'offline').length;
  const now = Date.now();
  const current = data.bookings.find((b) => b.start_at <= now && b.end_at > now && b.status === 'in_progress');
  const next = data.bookings.filter((b) => b.start_at > now).slice(0, 3);

  app.className = 'wrap';
  app.innerHTML = String(html`
    <header><div><h1>${r.name}</h1><div class="sub">${L.welcome || data.branding.org || ''}</div>
      <div class="status" style="margin-top:6px"><span class="dot ${offline ? 'bad' : r.readiness_status === 'degraded' ? 'warn' : ''}"></span>${offline ? `${offline} device(s) offline — help is on the way` : 'All systems ready'}${r.in_call ? ' · In a call' : ''}</div></div>
      <div style="text-align:right"><div class="clock" id="clock">${time(now)}</div>${L.show_help ? html`<button class="help-btn" data-help>${session ? 'Help chat' : 'Help'}</button>` : ''}</div></header>
    <main>
      <div class="col">
        <div class="card"><div class="hero">
          <button class="big ${roomOn ? 'off' : ''}" data-power="on"><span style="font-size:26px">▶</span>${roomOn ? 'Room is on' : 'Start meeting'}</button>
          <button class="big off" data-power="off"><span style="font-size:26px">■</span>End meeting</button></div></div>
        ${L.show_sources && inputCmd ? html`<div class="card"><h2>Source</h2><div class="btns">${inputCmd.params[0].options.map((o) => html`<button class="btn ${display.state.input === o ? 'on' : ''}" data-cmd="${display.id}|set_input|input|${o}">${o.replace('HDMI', 'HDMI ')}</button>`)}</div></div>` : ''}
        ${L.show_volume && volDev ? html`<div class="card"><h2>Audio</h2><div class="row"><button class="btn ${muted ? 'on' : ''}" data-cmd="${volDev.id}|${muted ? 'mute_off' : 'mute_on'}">${muted ? '🔇 Unmute' : '🔊 Mute'}</button>
          <input type="range" min="0" max="100" value="${vol}" data-vol="${volDev.id}" aria-label="Volume"><strong style="width:44px;text-align:right">${vol}%</strong></div>
          ${codec || mic ? html`<div class="row" style="margin-top:12px"><button class="btn ${micMuted ? 'on' : ''}" style="flex:1" data-cmd="${codec ? `${codec.id}|${micMuted ? 'mic_mute_off' : 'mic_mute_on'}` : `${mic.id}|${micMuted ? 'mute_off' : 'mute_on'}`}">${micMuted ? '🎙 Microphones muted — tap to unmute' : '🎙 Mute microphones'}</button></div>` : ''}</div>` : ''}
        ${L.show_camera && presetCmd ? html`<div class="card"><h2>Camera</h2><div class="btns">${presetCmd.params[0].options.map((o) => html`<button class="btn ${camera.state.preset === o ? 'on' : ''}" data-cmd="${camera.id}|recall_preset|preset|${o}">${o}</button>`)}
          ${cmdOf(camera, 'privacy_on') ? html`<button class="btn ${camera.state.privacy ? 'on' : ''}" data-cmd="${camera.id}|${camera.state.privacy ? 'privacy_off' : 'privacy_on'}">${camera.state.privacy ? 'Privacy on' : 'Privacy'}</button>` : ''}</div></div>` : ''}
        ${L.show_lighting && (sceneCmd || shades) ? html`<div class="card"><h2>Environment</h2>${sceneCmd ? html`<div class="btns">${sceneCmd.params[0].options.map((o) => html`<button class="btn ${lights.state.scene === o ? 'on' : ''}" data-cmd="${lights.id}|set_scene|scene|${o}">${o}</button>`)}</div>` : ''}
          ${shades ? html`<div class="btns" style="margin-top:10px"><button class="btn" data-cmd="${shades.id}|open">Shades open</button><button class="btn" data-cmd="${shades.id}|close">Shades closed</button></div>` : ''}</div>` : ''}
        ${L.buttons?.length ? html`<div class="card"><h2>Shortcuts</h2><div class="btns">${L.buttons.map((b, i) => html`<button class="btn" data-custom="${i}">${b.label}</button>`)}</div></div>` : ''}
      </div>
      <div class="col">
        ${L.show_schedule ? html`<div class="card meeting"><h2>Today</h2>
          ${current ? html`<div class="mtg now"><div class="t">${current.title}</div><div class="sub">${current.organizer} · until ${time(current.end_at)}</div></div>` : html`<div class="mtg"><div class="t">${r.occupied ? 'In use (no booking)' : 'Available now'}</div><div class="sub">${next[0] ? `Free until ${time(next[0].start_at)}` : 'Free for the rest of the day'}</div></div>`}
          ${next.map((b) => html`<div class="mtg"><div class="t">${b.title}</div><div class="sub">${time(b.start_at)} – ${time(b.end_at)} · ${b.organizer}</div></div>`)}</div>` : ''}
        ${codec ? html`<div class="card"><h2>${esc(codec.state.platform || 'Conferencing')}</h2><div class="sub" style="margin-bottom:10px">${codec.state.registered === false ? '⚠ Not signed in — the AV team has been alerted' : codec.state.call_status === 'in_call' ? 'In a call' : 'Ready to join'}</div>
          <div class="btns">${codec.state.call_status === 'in_call' ? html`<button class="btn danger" data-cmd="${codec.id}|hangup">Leave call</button>` : html`<button class="btn" data-join="${codec.id}">Join meeting</button>`}</div></div>` : ''}
        <div class="card"><h2>Room status</h2>${data.devices.filter((d) => !['usb', 'occupancy_sensor', 'network_switch', 'pdu', 'shades'].includes(d.category)).map((d) => html`<div class="row" style="justify-content:space-between;padding:6px 0;border-top:1px solid var(--border)"><span>${d.name.replace(r.name + ' ', '')}</span><span class="status"><span class="dot ${d.status === 'offline' ? 'bad' : d.status !== 'online' ? 'warn' : ''}"></span>${d.status === 'online' ? (d.power === 'off' ? 'Standby' : 'Ready') : d.status}</span></div>`)}</div>
      </div>
    </main>
    <div class="sheet ${session && sheetOpen ? 'show' : ''}" id="sheet"></div>`);
  if (sheetOpen) drawSheet();
}

let sheetOpen = false;
async function drawSheet() {
  const el = document.getElementById('sheet');
  el.classList.add('show');
  if (!session) {
    el.innerHTML = String(html`<div class="card"><h2>Request help</h2><p class="sub">Describe the problem and a technician will connect to this room.</p>
      <div class="btns" style="margin:10px 0">${['Display shows no signal', 'No sound', 'Camera not working', 'Can\'t join the call', 'Other'].map((q) => html`<button class="btn" data-issue="${q}">${q}</button>`)}</div>
      <textarea id="issue" rows="3" placeholder="Or type your issue…"></textarea>
      <div class="row" style="margin-top:12px;justify-content:flex-end"><button class="btn" data-close>Cancel</button><button class="btn on" data-send-help>Send request</button></div></div>`);
    return;
  }
  const s = await api(`/support/${session.id}`).catch(() => null);
  if (!s) { session = null; return drawSheet(); }
  session = s;
  el.innerHTML = String(html`<div class="card"><h2>Help · ${s.status === 'waiting' ? 'waiting for a technician' : s.status === 'active' ? `connected to ${s.tech_name}` : 'closed'}</h2>
    <div class="chat" id="chat">${s.messages.map((m) => html`<div class="msg ${m.sender === 'tech' ? '' : m.sender}"><div class="who">${m.name}</div>${m.body}</div>`)}</div>
    ${s.status !== 'closed' ? html`<form class="row chat-in" id="chat-form"><input name="m" placeholder="Type a message…" autocomplete="off"><button class="btn on" type="submit">Send</button></form>` : ''}
    <div class="row" style="margin-top:10px;justify-content:flex-end"><button class="btn" data-close>${s.status === 'closed' ? 'Done' : 'Minimize'}</button></div></div>`);
  const chat = document.getElementById('chat'); chat.scrollTop = chat.scrollHeight;
  if (s.status === 'closed') session = null;
}

app.addEventListener('click', async (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  try {
    if (t.dataset.power) { busy = true; await api('/power', { state: t.dataset.power }); toast(t.dataset.power === 'on' ? 'Starting room…' : 'Shutting down room…'); }
    else if (t.dataset.cmd) {
      const [id, command, pname, pval] = t.dataset.cmd.split('|');
      busy = true; const r = await api('/command', { device_id: Number(id), command, params: pname ? { [pname]: pval } : {} }); toast(r.message);
    } else if (t.dataset.custom != null) {
      const b = data.layout.buttons[Number(t.dataset.custom)];
      const dev = byCat(b.category)[0];
      if (!dev) throw new Error(`No ${b.category} in this room`);
      const def = cmdOf(dev, b.command);
      const params = def?.params?.[0] && b.param ? { [def.params[0].name]: b.param } : {};
      busy = true; const r = await api('/command', { device_id: dev.id, command: b.command, params }); toast(r.message);
    } else if (t.dataset.join) {
      busy = true; const r = await api('/command', { device_id: Number(t.dataset.join), command: 'dial', params: { uri: 'meeting@calendar' } }); toast(r.message);
    } else if (t.dataset.help != null) { sheetOpen = true; drawSheet(); return; }
    else if (t.dataset.close != null) { sheetOpen = false; document.getElementById('sheet').classList.remove('show'); return; }
    else if (t.dataset.issue) { document.getElementById('issue').value = t.dataset.issue; return; }
    else if (t.dataset.sendHelp != null) { session = await api('/help', { issue: document.getElementById('issue').value || 'Help requested' }); toast('A technician has been notified'); drawSheet(); return; }
    else return;
  } catch (ex) { toast(ex.message); }
  busy = false;
  setTimeout(load, 400);
});
app.addEventListener('change', async (e) => {
  if (!e.target.dataset.vol) return;
  const dev = data.devices.find((d) => d.id === Number(e.target.dataset.vol));
  try { const r = await api('/command', { device_id: dev.id, command: 'set_volume', params: { level: Number(e.target.value) } }); toast(r.message); } catch (ex) { toast(ex.message); }
  load();
});
app.addEventListener('submit', async (e) => {
  if (e.target.id !== 'chat-form') return;
  e.preventDefault();
  const v = e.target.m.value.trim();
  if (!v) return;
  await api(`/support/${session.id}/messages`, { body: v });
  drawSheet();
});
app.addEventListener('pointerdown', (e) => { if (e.target.type === 'range') busy = true; });
app.addEventListener('pointerup', () => { setTimeout(() => { busy = false; }, 300); });

setInterval(() => { const c = document.getElementById('clock'); if (c) c.textContent = time(Date.now()); }, 10000);
setInterval(() => { if (!sheetOpen && !busy) load(); else if (sheetOpen && session) drawSheet(); }, 4000);
load();
void raw;
