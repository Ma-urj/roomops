// Device category behaviour models. Each category describes telemetry, control commands,
// simulated behaviour (tick) and room-readiness functional checks.
import { rand, randInt, pick, chance, clamp, round } from '../lib/util.js';

const walk = (v, step, min, max, target, pull = 0.08) =>
  clamp(v + (Math.random() - 0.5) * step + (target != null ? (target - v) * pull : 0), min, max);

const num = (key, label, unit, extra = {}) => ({ key, label, unit, type: 'number', ...extra });
const bool = (key, label, extra = {}) => ({ key, label, type: 'bool', ...extra });
const str = (key, label, extra = {}) => ({ key, label, type: 'string', ...extra });

const cmd = (name, label, params = [], extra = {}) => ({ name, label, params, ...extra });
const pEnum = (name, label, options) => ({ name, label, type: 'enum', options });
const pNum = (name, label, min, max, step = 1) => ({ name, label, type: 'number', min, max, step });
const pStr = (name, label) => ({ name, label, type: 'string' });

const REBOOT = cmd('reboot', 'Reboot', [], { danger: true });
const POWER_ON = cmd('power_on', 'Power on', [], { icon: 'power' });
const POWER_OFF = cmd('power_off', 'Power off', [], { icon: 'power' });

function powerDraw(dev) {
  const on = dev.driver?.power_on_w ?? CATEGORIES[dev.category]?.power?.on ?? 10;
  const sb = dev.driver?.power_standby_w ?? CATEGORIES[dev.category]?.power?.standby ?? 1;
  if (dev.status === 'offline' && dev.fault === 'outlet_off') return 0;
  return dev.power === 'on' ? on * rand(0.93, 1.05) : sb;
}

function fnCheck(key, name, pass, detail, critical = false) {
  return { key, name, critical, pass: !!pass, detail, ms: randInt(120, 900) };
}

export const CATEGORIES = {
  display: {
    label: 'Display', icon: 'monitor', powerable: true, power: { on: 165, standby: 0.5 },
    telemetry: [
      str('input', 'Input'), num('volume', 'Volume', '%'), bool('mute', 'Muted'), bool('signal', 'Signal detected'),
      num('temperature_c', 'Temperature', '°C', { chart: true }), num('power_w', 'Power draw', 'W', { chart: true }),
      num('hours_on', 'Panel hours', 'h'),
    ],
    commands: (drv) => [POWER_ON, POWER_OFF,
      cmd('set_input', 'Select input', [pEnum('input', 'Input', drv?.options?.inputs || ['HDMI1', 'HDMI2', 'DisplayPort', 'USB-C'])]),
      cmd('set_volume', 'Set volume', [pNum('level', 'Level', 0, 100)]), cmd('mute_on', 'Mute'), cmd('mute_off', 'Unmute'), REBOOT],
    init: (drv) => ({ input: (drv?.options?.inputs || ['HDMI1'])[0], volume: randInt(20, 45), mute: false, signal: false,
      temperature_c: rand(22, 26), power_w: 0.5, hours_on: randInt(800, 22000) }),
    config: (drv) => ({ network: { dhcp: false, vlan: 110 }, inputs: drv?.options?.inputs || ['HDMI1', 'HDMI2'],
      cec_enabled: true, eco_mode: 'auto', max_volume: 80, power_on_input: (drv?.options?.inputs || ['HDMI1'])[0], osd_lock: true }),
    tick(d, env) {
      const s = d.state;
      if (d.power === 'on') {
        s.temperature_c = walk(s.temperature_c, 0.6, 18, 85, 44);
        s.hours_on += env.dt / 3600;
        if (env.occupied) s.signal = chance(0.995) ? true : s.signal; else if (chance(0.05)) s.signal = false;
      } else {
        s.temperature_c = walk(s.temperature_c, 0.3, 15, 85, env.ambient);
        s.signal = false;
      }
      s.power_w = round(powerDraw(d), 1);
    },
    command(d, name, p) {
      const s = d.state;
      if (name === 'power_on') { d.power = 'on'; return 'Display powered on'; }
      if (name === 'power_off') { d.power = 'off'; return 'Display powered off'; }
      if (name === 'set_input') { s.input = p.input; return `Input set to ${p.input}`; }
      if (name === 'set_volume') { s.volume = clamp(Number(p.level), 0, 100); return `Volume set to ${s.volume}%`; }
      if (name === 'mute_on') { s.mute = true; return 'Muted'; }
      if (name === 'mute_off') { s.mute = false; return 'Unmuted'; }
    },
    checks: (d) => [
      fnCheck('power_test', 'Power-on response', chance(0.996), 'Panel acknowledged power command', true),
      fnCheck('input_signal', 'Input signal path', chance(0.975), 'Test pattern detected on active input'),
      fnCheck('temperature', 'Operating temperature', d.state.temperature_c < 65, `${round(d.state.temperature_c)}°C`),
    ],
  },

  projector: {
    label: 'Projector', icon: 'projector', powerable: true, power: { on: 340, standby: 0.5 },
    telemetry: [
      str('input', 'Input'), bool('blank', 'Video mute'), num('lamp_hours', 'Lamp hours', 'h'), num('lamp_pct', 'Lamp life used', '%', { chart: true }),
      num('filter_hours', 'Filter hours', 'h'), num('temperature_c', 'Temperature', '°C', { chart: true }), num('power_w', 'Power draw', 'W', { chart: true }),
    ],
    commands: (drv) => [POWER_ON, POWER_OFF,
      cmd('set_input', 'Select input', [pEnum('input', 'Input', drv?.options?.inputs || ['HDMI1', 'HDMI2', 'HDBaseT'])]),
      cmd('blank_on', 'Video mute on'), cmd('blank_off', 'Video mute off'), cmd('reset_filter', 'Reset filter timer'), REBOOT],
    init: (drv) => {
      const life = drv?.rated_life_h || 5000;
      const hours = randInt(Math.round(life * 0.1), Math.round(life * 0.97));
      return { input: 'HDMI1', blank: false, lamp_life_h: life, lamp_hours: hours, lamp_pct: round((hours / life) * 100),
        filter_hours: randInt(50, 2200), temperature_c: rand(22, 26), power_w: 0.5 };
    },
    config: () => ({ network: { dhcp: false, vlan: 110 }, lamp_mode: 'eco', keystone: 0, ceiling_mount: true, auto_power_off_min: 30, standby_mode: 'network' }),
    tick(d, env) {
      const s = d.state;
      if (d.power === 'on') {
        s.temperature_c = walk(s.temperature_c, 0.7, 18, 90, 41);
        s.lamp_hours += env.dt / 3600;
        s.filter_hours += env.dt / 3600;
      } else s.temperature_c = walk(s.temperature_c, 0.3, 15, 90, env.ambient);
      s.lamp_pct = round((s.lamp_hours / (s.lamp_life_h || 5000)) * 100);
      s.power_w = round(powerDraw(d), 1);
    },
    command(d, name, p) {
      const s = d.state;
      if (name === 'power_on') { d.power = 'on'; return 'Projector warming up'; }
      if (name === 'power_off') { d.power = 'off'; return 'Projector cooling down'; }
      if (name === 'set_input') { s.input = p.input; return `Input set to ${p.input}`; }
      if (name === 'blank_on') { s.blank = true; return 'Video muted'; }
      if (name === 'blank_off') { s.blank = false; return 'Video unmuted'; }
      if (name === 'reset_filter') { s.filter_hours = 0; return 'Filter timer reset'; }
    },
    checks: (d) => [
      fnCheck('power_test', 'Lamp ignition', chance(0.994), 'Lamp strike confirmed', true),
      fnCheck('lamp_life', 'Lamp life remaining', d.state.lamp_pct < 95, `${round(100 - d.state.lamp_pct)}% remaining`),
      fnCheck('filter', 'Filter condition', d.state.filter_hours < 2000, `${Math.round(d.state.filter_hours)} h since clean`),
      fnCheck('temperature', 'Operating temperature', d.state.temperature_c < 70, `${round(d.state.temperature_c)}°C`),
    ],
  },

  camera: {
    label: 'Camera', icon: 'camera', powerable: false, power: { on: 13, standby: 13 },
    telemetry: [str('preset', 'Preset'), bool('streaming', 'Streaming'), bool('privacy', 'Privacy mode'),
      num('temperature_c', 'Temperature', '°C', { chart: true }), num('zoom', 'Zoom', 'x')],
    commands: () => [cmd('recall_preset', 'Recall preset', [pEnum('preset', 'Preset', ['Home', 'Wide', 'Presenter', 'Whiteboard', 'Table'])]),
      cmd('privacy_on', 'Privacy on'), cmd('privacy_off', 'Privacy off'), cmd('home', 'Home position'), REBOOT],
    init: () => ({ preset: 'Home', streaming: false, privacy: false, temperature_c: rand(30, 36), zoom: 1 }),
    config: () => ({ network: { dhcp: true }, auto_framing: true, resolution: '1080p60', poe: true, tally_light: true }),
    tick(d, env) {
      const s = d.state;
      s.streaming = !!env.inCall && !s.privacy;
      s.temperature_c = walk(s.temperature_c, 0.5, 20, 80, s.streaming ? 44 : 36);
    },
    command(d, name, p) {
      const s = d.state;
      if (name === 'recall_preset') { s.preset = p.preset; s.zoom = { Home: 1, Wide: 1, Presenter: 3, Whiteboard: 2, Table: 1.5 }[p.preset] || 1; return `Preset "${p.preset}" recalled`; }
      if (name === 'privacy_on') { s.privacy = true; return 'Privacy shutter closed'; }
      if (name === 'privacy_off') { s.privacy = false; return 'Privacy shutter opened'; }
      if (name === 'home') { s.preset = 'Home'; s.zoom = 1; return 'Camera homed'; }
    },
    checks: (d) => [
      fnCheck('video_feed', 'Video feed', !d.state.privacy && chance(0.996), d.state.privacy ? 'Privacy shutter closed' : 'Frames received', true),
      fnCheck('ptz', 'PTZ mechanics', chance(0.99), 'Pan/tilt sweep completed'),
    ],
  },

  microphone: {
    label: 'Microphone', icon: 'mic', powerable: false, power: { on: 6, standby: 6 },
    telemetry: [bool('mute', 'Muted'), num('level_db', 'Audio level', 'dBFS', { chart: true }), num('battery_pct', 'Battery', '%', { chart: true }), num('rf_db', 'RF signal', 'dBm')],
    commands: () => [cmd('mute_on', 'Mute'), cmd('mute_off', 'Unmute'), cmd('identify', 'Identify (flash LED)'), REBOOT],
    init: (drv) => (drv?.options?.wireless
      ? { mute: false, level_db: -65, battery_pct: randInt(55, 100), rf_db: randInt(-60, -45) }
      : { mute: false, level_db: -65 }),
    config: (drv) => ({ network: { dhcp: true }, lobe_mode: drv?.options?.wireless ? null : 'automatic', gain_db: 0, led_color: 'green', dante_name: `MIC-${randInt(100, 999)}` }),
    tick(d, env) {
      const s = d.state;
      s.level_db = round(env.occupied && !s.mute ? rand(-38, -14) : rand(-72, -60), 1);
      if (s.battery_pct != null) {
        if (env.occupied) s.battery_pct = Math.max(0, s.battery_pct - 0.012 * env.dt / 5);
        else if (env.hour >= 19 || env.hour < 7) s.battery_pct = Math.min(100, s.battery_pct + 0.06 * env.dt / 5);
        s.battery_pct = round(s.battery_pct, 1);
        s.rf_db = round(walk(s.rf_db, 1.5, -90, -30, -52), 0);
      }
    },
    command(d, name) {
      if (name === 'mute_on') { d.state.mute = true; return 'Microphone muted'; }
      if (name === 'mute_off') { d.state.mute = false; return 'Microphone unmuted'; }
      if (name === 'identify') return 'LED flashing for 10 seconds';
    },
    checks: (d) => {
      const c = [fnCheck('audio', 'Audio signal path', chance(0.994), 'Tone detected at DSP input', true)];
      if (d.state.battery_pct != null) c.push(fnCheck('battery', 'Battery level', d.state.battery_pct > 20, `${Math.round(d.state.battery_pct)}%`));
      return c;
    },
  },

  dsp: {
    label: 'Audio DSP', icon: 'sliders', powerable: false, power: { on: 45, standby: 45 },
    telemetry: [num('master_volume', 'Master volume', '%'), bool('mute', 'Muted'), str('preset', 'Preset'), num('active_channels', 'Active channels', ''),
      num('temperature_c', 'Temperature', '°C', { chart: true }), num('power_w', 'Power draw', 'W')],
    commands: () => [cmd('set_volume', 'Set volume', [pNum('level', 'Level', 0, 100)]), cmd('mute_on', 'Mute all'), cmd('mute_off', 'Unmute all'),
      cmd('recall_preset', 'Recall preset', [pEnum('preset', 'Preset', ['Default', 'Presentation', 'Video Call', 'Lecture'])]), REBOOT],
    init: () => ({ master_volume: randInt(45, 65), mute: false, preset: 'Default', active_channels: 0, temperature_c: rand(30, 38), power_w: 45 }),
    config: () => ({ network: { dhcp: false, vlan: 120 }, aec_enabled: true, agc_enabled: true, noise_reduction: 'medium', dante_enabled: true }),
    tick(d, env) {
      const s = d.state;
      s.active_channels = env.occupied ? randInt(2, 8) : 0;
      s.temperature_c = walk(s.temperature_c, 0.4, 20, 85, 39);
      s.power_w = round(powerDraw(d), 1);
    },
    command(d, name, p) {
      const s = d.state;
      if (name === 'set_volume') { s.master_volume = clamp(Number(p.level), 0, 100); return `Master volume ${s.master_volume}%`; }
      if (name === 'mute_on') { s.mute = true; return 'All outputs muted'; }
      if (name === 'mute_off') { s.mute = false; return 'Outputs unmuted'; }
      if (name === 'recall_preset') { s.preset = p.preset; return `Preset "${p.preset}" recalled`; }
    },
    checks: (d) => [
      fnCheck('audio_path', 'End-to-end audio path', chance(0.996), 'Loopback tone verified', true),
      fnCheck('temperature', 'Operating temperature', d.state.temperature_c < 70, `${round(d.state.temperature_c)}°C`),
    ],
  },

  codec: {
    label: 'Video Conferencing', icon: 'video', powerable: true, power: { on: 60, standby: 12 },
    telemetry: [str('platform', 'Platform'), str('call_status', 'Call status'), bool('registered', 'Cloud registered'),
      num('peripherals', 'Peripherals connected', ''), bool('mic_mute', 'Mic muted'),
      num('cpu_pct', 'CPU', '%', { chart: true }), num('temperature_c', 'Temperature', '°C', { chart: true }), str('app_version', 'App version')],
    commands: () => [cmd('wake', 'Wake'), cmd('standby', 'Standby'), cmd('dial', 'Dial', [pStr('uri', 'Meeting URI / number')]), cmd('hangup', 'Hang up'),
      cmd('mic_mute_on', 'Mute microphones'), cmd('mic_mute_off', 'Unmute microphones'), cmd('restart_app', 'Restart meeting app'), REBOOT],
    init: (drv, room) => ({ platform: room?.platform && room.platform !== 'None' ? room.platform : (drv?.options?.platform || 'Microsoft Teams'),
      call_status: 'idle', registered: true, peripherals: randInt(3, 5), mic_mute: false, cpu_pct: rand(4, 12), temperature_c: rand(35, 42),
      app_version: drv?.options?.app_version || '5.4.12', call_uri: null }),
    config: () => ({ network: { dhcp: true, proxy: 'auto' }, calendar_sync: 'Exchange Online', auto_answer: false, content_share: 'HDMI + wireless', time_zone: 'local' }),
    tick(d, env) {
      const s = d.state;
      if (s.registered && chance(0.00006 * env.dt)) s.registered = false;
      else if (!s.registered && chance(0.0012 * env.dt)) s.registered = true;
      if (env.inCall && s.registered && d.power === 'on') { if (s.call_status !== 'in_call') s.call_status = 'in_call'; }
      else if (!env.inCall && s.call_status === 'in_call' && !s.call_uri) s.call_status = 'idle';
      s.cpu_pct = round(walk(s.cpu_pct, 6, 1, 100, s.call_status === 'in_call' ? 55 : 8, 0.15), 1);
      s.temperature_c = round(walk(s.temperature_c, 0.5, 25, 90, s.call_status === 'in_call' ? 52 : 41), 1);
    },
    command(d, name, p) {
      const s = d.state;
      if (name === 'wake') { d.power = 'on'; return 'System awake'; }
      if (name === 'standby') { d.power = 'off'; s.call_status = 'idle'; return 'System in standby'; }
      if (name === 'dial') { if (!s.registered) throw new Error('Not registered to cloud service'); d.power = 'on'; s.call_status = 'in_call'; s.call_uri = p.uri; return `Dialing ${p.uri}`; }
      if (name === 'hangup') { s.call_status = 'idle'; s.call_uri = null; return 'Call ended'; }
      if (name === 'mic_mute_on') { s.mic_mute = true; return 'Microphones muted'; }
      if (name === 'mic_mute_off') { s.mic_mute = false; return 'Microphones unmuted'; }
      if (name === 'restart_app') { s.registered = true; s.call_status = 'idle'; return 'Meeting app restarted and re-registered'; }
    },
    checks: (d) => [
      fnCheck('registration', 'Cloud service registration', d.state.registered, d.state.registered ? `${d.state.platform} signed in` : 'Not registered', true),
      fnCheck('peripherals', 'Peripherals connected', d.state.peripherals >= 2, `${d.state.peripherals} devices`),
      fnCheck('calendar', 'Calendar sync', chance(0.99), 'Room calendar reachable'),
      fnCheck('test_call', 'Test call (loopback)', d.state.registered && chance(0.996), 'Media path verified', true),
    ],
  },

  controller: {
    label: 'Control Processor', icon: 'cpu', powerable: false, power: { on: 18, standby: 18 },
    telemetry: [str('program', 'Program status'), num('cpu_pct', 'CPU', '%', { chart: true }), num('memory_pct', 'Memory', '%', { chart: true }),
      num('uptime_h', 'Uptime', 'h'), num('temperature_c', 'Temperature', '°C')],
    commands: () => [cmd('restart_program', 'Restart program'), REBOOT],
    init: () => ({ program: 'Running', cpu_pct: rand(5, 20), memory_pct: rand(30, 55), uptime_h: randInt(10, 2000), temperature_c: rand(35, 42) }),
    config: () => ({ network: { dhcp: false, vlan: 100 }, program_file: 'room_control_v3.lpz', ssh_enabled: true, ntp: 'pool.ntp.org', ip_table: 8 }),
    tick(d, env) {
      const s = d.state;
      s.cpu_pct = round(walk(s.cpu_pct, 4, 1, 100, env.occupied ? 25 : 10), 1);
      s.memory_pct = round(walk(s.memory_pct, 0.4, 10, 99, s.memory_pct + 0.02), 1);
      s.uptime_h = round(s.uptime_h + env.dt / 3600, 2);
      s.temperature_c = round(walk(s.temperature_c, 0.3, 20, 80, 40), 1);
      if (s.program === 'Running' && chance(0.000004 * env.dt)) s.program = 'Stopped';
    },
    command(d, name) {
      if (name === 'restart_program') { d.state.program = 'Running'; d.state.memory_pct = rand(30, 45); return 'Program restarted'; }
    },
    onReboot(d) { d.state.uptime_h = 0; d.state.program = 'Running'; d.state.memory_pct = rand(28, 40); },
    checks: (d) => [fnCheck('program', 'Control program running', d.state.program === 'Running', d.state.program, true)],
  },

  touch_panel: {
    label: 'Touch Panel', icon: 'tablet', powerable: false, power: { on: 9, standby: 4 },
    telemetry: [str('page', 'Current page'), num('brightness', 'Brightness', '%'), num('uptime_h', 'Uptime', 'h')],
    commands: () => [cmd('wake', 'Wake screen'), cmd('set_brightness', 'Set brightness', [pNum('level', 'Level', 10, 100)]), REBOOT],
    init: () => ({ page: 'Home', brightness: 80, uptime_h: randInt(5, 900) }),
    config: () => ({ network: { dhcp: true }, sleep_timeout_s: 120, ui_project: 'standard_room.vtz', kiosk: true }),
    tick(d, env) { d.state.page = env.inCall ? 'In Call' : env.occupied ? 'Presentation' : 'Home'; d.state.uptime_h = round(d.state.uptime_h + env.dt / 3600, 2); },
    command(d, name, p) {
      if (name === 'wake') return 'Screen woken';
      if (name === 'set_brightness') { d.state.brightness = clamp(Number(p.level), 10, 100); return `Brightness ${d.state.brightness}%`; }
    },
    onReboot(d) { d.state.uptime_h = 0; },
    checks: () => [fnCheck('ui', 'User interface responsive', chance(0.998), 'UI heartbeat received', true)],
  },

  switcher: {
    label: 'Matrix Switcher', icon: 'shuffle', powerable: false, power: { on: 55, standby: 55 },
    telemetry: [str('route_summary', 'Routes'), num('active_inputs', 'Active inputs', ''), num('temperature_c', 'Temperature', '°C', { chart: true }), num('fan_rpm', 'Fan', 'rpm')],
    commands: () => [cmd('route', 'Route', [pEnum('input', 'Input', ['In 1', 'In 2', 'In 3', 'In 4', 'In 5', 'In 6']), pEnum('output', 'Output', ['Out 1', 'Out 2', 'Out 3', 'Out 4'])]), REBOOT],
    init: () => ({ routes: { 'Out 1': 'In 1', 'Out 2': 'In 1', 'Out 3': 'In 2', 'Out 4': 'In 3' }, route_summary: 'Out1←In1, Out2←In1', active_inputs: 0, temperature_c: rand(32, 40), fan_rpm: 2200 }),
    config: () => ({ network: { dhcp: false, vlan: 110 }, hdcp_mode: 'follow', edid: '1080p 2ch', auto_switch: false }),
    tick(d, env) {
      const s = d.state;
      s.active_inputs = env.occupied ? randInt(1, 3) : 0;
      s.temperature_c = round(walk(s.temperature_c, 0.4, 20, 85, 41), 1);
      s.fan_rpm = Math.round(1800 + (s.temperature_c - 30) * 60 + rand(-40, 40));
      s.route_summary = Object.entries(s.routes).slice(0, 3).map(([o, i]) => `${o.replace(' ', '')}←${i.replace(' ', '')}`).join(', ');
    },
    command(d, name, p) {
      if (name === 'route') { d.state.routes[p.output] = p.input; return `${p.input} → ${p.output}`; }
    },
    checks: () => [fnCheck('routing', 'Signal routing test', chance(0.997), 'Test pattern routed to all outputs', true)],
  },

  pdu: {
    label: 'Power Distribution', icon: 'plug', powerable: false, power: { on: 4, standby: 4 },
    telemetry: [num('total_power_w', 'Total load', 'W', { chart: true }), num('current_a', 'Current', 'A'), num('voltage', 'Voltage', 'V'),
      num('outlets_on', 'Outlets on', ''), num('temperature_c', 'Temperature', '°C')],
    commands: (drv) => {
      const outlets = Array.from({ length: drv?.options?.outlets || 8 }, (_, i) => String(i + 1));
      return [cmd('outlet_on', 'Outlet on', [pEnum('outlet', 'Outlet', outlets)]), cmd('outlet_off', 'Outlet off', [pEnum('outlet', 'Outlet', outlets)], { danger: true }),
        cmd('outlet_cycle', 'Power-cycle outlet', [pEnum('outlet', 'Outlet', outlets)], { danger: true }), REBOOT];
    },
    init: (drv) => ({ outlets: Array.from({ length: drv?.options?.outlets || 8 }, (_, i) => ({ n: i + 1, name: `Outlet ${i + 1}`, state: 'on', power_w: 0, device_id: null })),
      total_power_w: 0, current_a: 0, voltage: 120, outlets_on: 8, temperature_c: rand(26, 32) }),
    config: (drv) => ({ network: { dhcp: false, vlan: 100 }, outlet_count: drv?.options?.outlets || 8, overload_threshold_a: 12, sequence_delay_s: 2, snmp: 'v3' }),
    tick(d, env, sim) {
      const s = d.state;
      let total = 0;
      for (const o of s.outlets) {
        const dev = o.device_id ? sim.devices.get(o.device_id) : null;
        o.power_w = o.state === 'on' ? round(dev ? dev.state.power_w ?? powerDraw(dev) : 0, 1) : 0;
        total += o.power_w;
      }
      s.total_power_w = round(total + 4, 1);
      s.voltage = round(rand(118.5, 121.5), 1);
      s.current_a = round(s.total_power_w / s.voltage, 2);
      s.outlets_on = s.outlets.filter((o) => o.state === 'on').length;
      s.temperature_c = round(walk(s.temperature_c, 0.3, 15, 70, 29), 1);
    },
    command(d, name, p, sim) {
      const o = d.state.outlets.find((x) => String(x.n) === String(p.outlet));
      if (!o) throw new Error(`Unknown outlet ${p.outlet}`);
      if (name === 'outlet_on') { o.state = 'on'; sim.outletPower(o.device_id, true); return `Outlet ${o.n} (${o.name}) on`; }
      if (name === 'outlet_off') { o.state = 'off'; sim.outletPower(o.device_id, false); return `Outlet ${o.n} (${o.name}) off`; }
      if (name === 'outlet_cycle') {
        o.state = 'off'; sim.outletPower(o.device_id, false);
        setTimeout(() => { o.state = 'on'; sim.outletPower(o.device_id, true); }, 4000);
        return `Outlet ${o.n} (${o.name}) power-cycled`;
      }
    },
    checks: (d) => [fnCheck('load', 'Load within capacity', d.state.current_a < 12, `${d.state.current_a} A`)],
  },

  pc: {
    label: 'Room PC', icon: 'pc', powerable: true, power: { on: 65, standby: 2 },
    telemetry: [str('user', 'Signed-in user'), str('apps', 'Running apps'), num('cpu_pct', 'CPU', '%', { chart: true }), num('memory_pct', 'Memory', '%', { chart: true }),
      num('disk_pct', 'Disk used', '%'), num('uptime_h', 'Uptime', 'h'), str('os', 'OS'), num('power_w', 'Power draw', 'W')],
    commands: () => [cmd('wake', 'Wake (Wake-on-LAN)'), cmd('shutdown', 'Shut down', [], { danger: true }), cmd('logoff', 'Log off user'),
      cmd('launch_app', 'Launch application', [pEnum('app', 'Application', ['Microsoft Teams', 'Zoom', 'PowerPoint', 'Web Browser', 'Lecture Capture'])]),
      cmd('close_apps', 'Close all applications'), cmd('clear_temp', 'Clear temp files'), REBOOT],
    init: () => ({ user: null, apps: '', cpu_pct: rand(2, 8), memory_pct: rand(25, 40), disk_pct: rand(35, 88), uptime_h: randInt(2, 300),
      os: pick(['Windows 11 23H2', 'Windows 11 24H2', 'Windows 10 22H2']), power_w: 2 }),
    config: () => ({ network: { dhcp: true }, domain: 'CORP', auto_logon: true, windows_update: 'managed', bitlocker: true, agent: 'RoomOps Agent 2.3' }),
    tick(d, env) {
      const s = d.state;
      if (d.power === 'on') {
        s.cpu_pct = round(walk(s.cpu_pct, 6, 1, 100, env.occupied ? 35 : 5, 0.12), 1);
        s.memory_pct = round(walk(s.memory_pct, 1, 10, 99, env.occupied ? 62 : 35), 1);
        s.uptime_h = round(s.uptime_h + env.dt / 3600, 2);
        if (env.occupied && !s.user) { s.user = pick(['presenter', 'j.smith', 'lecturer01', 'guest']); s.apps = pick(['Microsoft Teams, PowerPoint', 'Zoom', 'Web Browser', 'PowerPoint']); }
        if (!env.occupied && s.user && chance(0.02)) { s.user = null; s.apps = ''; }
        s.disk_pct = round(Math.min(99, s.disk_pct + 0.00002 * env.dt), 2);
      } else { s.cpu_pct = 0; s.user = null; s.apps = ''; }
      s.power_w = round(powerDraw(d), 1);
    },
    command(d, name, p) {
      const s = d.state;
      if (name === 'wake') { d.power = 'on'; return 'Wake-on-LAN packet sent'; }
      if (name === 'shutdown') { d.power = 'off'; return 'Shutting down'; }
      if (name === 'logoff') { s.user = null; s.apps = ''; return 'User logged off'; }
      if (name === 'launch_app') { s.apps = s.apps ? `${s.apps}, ${p.app}` : p.app; return `${p.app} launched`; }
      if (name === 'close_apps') { s.apps = ''; return 'Applications closed'; }
      if (name === 'clear_temp') { const freed = Math.min(s.disk_pct - 20, rand(3, 12)); s.disk_pct = round(s.disk_pct - freed, 1); return `Freed ${round(freed)}% disk space`; }
    },
    onReboot(d) { d.state.uptime_h = 0; d.state.user = null; d.state.apps = ''; d.power = 'on'; },
    checks: (d) => [
      fnCheck('agent', 'Management agent responding', d.power === 'on' || chance(0.98), d.power === 'on' ? 'Agent heartbeat OK' : 'Woken via Wake-on-LAN; agent responded', true),
      fnCheck('disk', 'Disk space', d.state.disk_pct < 90, `${Math.round(d.state.disk_pct)}% used`),
      fnCheck('apps', 'Meeting apps installed', chance(0.995), 'Teams, Zoom present'),
    ],
  },

  usb: {
    label: 'USB Peripheral', icon: 'usb', powerable: false, power: { on: 3, standby: 3 },
    telemetry: [bool('connected', 'Connected'), str('device_type', 'Type'), str('host', 'Host')],
    commands: () => [],
    init: (drv) => ({ connected: true, device_type: drv?.options?.usb_type || 'Speakerphone', host: 'Room PC' }),
    config: () => ({ firmware_channel: 'stable' }),
    tick(d, env) { const s = d.state; if (s.connected && chance(0.00002 * env.dt)) s.connected = false; else if (!s.connected && chance(0.003 * env.dt)) s.connected = true; },
    checks: (d) => [fnCheck('usb', 'USB enumeration', d.state.connected, d.state.connected ? 'Device enumerated on host' : 'Not detected', true)],
  },

  network_switch: {
    label: 'Network Switch', icon: 'network', powerable: false, power: { on: 40, standby: 40 },
    telemetry: [num('ports_up', 'Ports up', ''), num('poe_used_w', 'PoE used', 'W', { chart: true }), num('poe_budget_w', 'PoE budget', 'W'),
      num('cpu_pct', 'CPU', '%'), num('temperature_c', 'Temperature', '°C', { chart: true })],
    commands: () => [cmd('poe_cycle', 'PoE cycle port', [pNum('port', 'Port', 1, 24)], { danger: true }), REBOOT],
    init: () => ({ ports_up: randInt(6, 14), ports_total: 24, poe_used_w: rand(60, 120), poe_budget_w: 240, cpu_pct: rand(3, 12), temperature_c: rand(35, 45) }),
    config: () => ({ vlans: [100, 110, 120], igmp_snooping: true, lldp: true, qos: 'AV-profile', stp: 'rstp' }),
    tick(d, env) {
      const s = d.state;
      s.poe_used_w = round(walk(s.poe_used_w, 3, 20, s.poe_budget_w, env.occupied ? 140 : 95), 1);
      s.cpu_pct = round(walk(s.cpu_pct, 2, 1, 100, 8), 1);
      s.temperature_c = round(walk(s.temperature_c, 0.3, 20, 80, 42), 1);
    },
    command(d, name, p) { if (name === 'poe_cycle') return `PoE on port ${p.port} cycled`; },
    checks: (d) => [fnCheck('poe', 'PoE budget headroom', d.state.poe_used_w < d.state.poe_budget_w * 0.9, `${Math.round(d.state.poe_used_w)}/${d.state.poe_budget_w} W`)],
  },

  lighting: {
    label: 'Lighting', icon: 'bulb', powerable: true, power: { on: 220, standby: 1 },
    telemetry: [str('scene', 'Scene'), num('level', 'Level', '%'), num('power_w', 'Power draw', 'W', { chart: true })],
    commands: () => [cmd('set_scene', 'Recall scene', [pEnum('scene', 'Scene', ['Off', 'Meeting', 'Presentation', 'Video', 'Full'])]), cmd('set_level', 'Set level', [pNum('level', 'Level', 0, 100)])],
    init: () => ({ scene: 'Off', level: 0, power_w: 1 }),
    config: () => ({ daylight_harvesting: true, occupancy_linked: true, fade_ms: 1500 }),
    tick(d) { const s = d.state; d.power = s.level > 0 ? 'on' : 'off'; s.power_w = round(s.level > 0 ? (d.driver?.power_on_w || 220) * (s.level / 100) : 1, 1); },
    command(d, name, p) {
      const levels = { Off: 0, Meeting: 75, Presentation: 40, Video: 85, Full: 100 };
      if (name === 'set_scene') { d.state.scene = p.scene; d.state.level = levels[p.scene] ?? 50; d.power = d.state.level ? 'on' : 'off'; return `Scene "${p.scene}"`; }
      if (name === 'set_level') { d.state.level = clamp(Number(p.level), 0, 100); d.state.scene = 'Custom'; d.power = d.state.level ? 'on' : 'off'; return `Lighting ${d.state.level}%`; }
      if (name === 'power_on') { d.state.scene = 'Meeting'; d.state.level = 75; d.power = 'on'; return 'Lights on'; }
      if (name === 'power_off') { d.state.scene = 'Off'; d.state.level = 0; d.power = 'off'; return 'Lights off'; }
    },
    checks: () => [fnCheck('scene', 'Scene recall', chance(0.995), 'Scene acknowledged')],
  },

  shades: {
    label: 'Shades', icon: 'blinds', powerable: false, power: { on: 2, standby: 2 },
    telemetry: [num('position', 'Position (open)', '%')],
    commands: () => [cmd('open', 'Open'), cmd('close', 'Close'), cmd('set_position', 'Set position', [pNum('position', 'Open %', 0, 100)])],
    init: () => ({ position: 100 }),
    config: () => ({ motor: 'Sivoia QS', group: 'Window wall', limits_set: true }),
    tick() {},
    command(d, name, p) {
      if (name === 'open') { d.state.position = 100; return 'Shades opened'; }
      if (name === 'close') { d.state.position = 0; return 'Shades closed'; }
      if (name === 'set_position') { d.state.position = clamp(Number(p.position), 0, 100); return `Shades ${d.state.position}% open`; }
    },
    checks: () => [fnCheck('motor', 'Motor response', chance(0.995), 'Limit switch confirmed')],
  },

  occupancy_sensor: {
    label: 'Occupancy Sensor', icon: 'users', powerable: false, power: { on: 2, standby: 2 },
    telemetry: [bool('occupied', 'Occupied'), num('people_count', 'People', '', { chart: true }), num('temperature_c', 'Room temperature', '°C', { chart: true }),
      num('humidity_pct', 'Humidity', '%'), num('co2_ppm', 'CO₂', 'ppm', { chart: true }), num('lux', 'Light level', 'lux')],
    commands: () => [cmd('recalibrate', 'Recalibrate')],
    init: () => ({ occupied: false, people_count: 0, temperature_c: rand(20.5, 22.5), humidity_pct: rand(35, 48), co2_ppm: randInt(420, 520), lux: randInt(200, 500) }),
    config: () => ({ sensitivity: 'medium', timeout_min: 10, count_mode: 'thermopile' }),
    tick(d, env) {
      const s = d.state;
      s.occupied = !!env.occupied;
      s.people_count = env.peopleCount || 0;
      s.co2_ppm = Math.round(walk(s.co2_ppm, 10, 380, 2500, 430 + s.people_count * 55, 0.05));
      s.temperature_c = round(walk(s.temperature_c, 0.1, 16, 32, 21.2 + s.people_count * 0.12), 1);
      s.humidity_pct = round(walk(s.humidity_pct, 0.4, 20, 70, 42), 1);
      s.lux = Math.round(walk(s.lux, 15, 0, 1200, env.hour >= 7 && env.hour <= 18 ? 420 : 30));
    },
    command(d, name) { if (name === 'recalibrate') return 'Sensor recalibrated'; },
    checks: () => [fnCheck('sensor', 'Sensor reporting', chance(0.995), 'Fresh reading received')],
  },

  amplifier: {
    label: 'Amplifier', icon: 'speaker', powerable: true, power: { on: 180, standby: 3 },
    telemetry: [num('volume', 'Volume', '%'), bool('mute', 'Muted'), bool('protect', 'Protect mode'), num('temperature_c', 'Temperature', '°C', { chart: true }), num('power_w', 'Power draw', 'W', { chart: true })],
    commands: () => [POWER_ON, POWER_OFF, cmd('set_volume', 'Set volume', [pNum('level', 'Level', 0, 100)]), cmd('mute_on', 'Mute'), cmd('mute_off', 'Unmute'), REBOOT],
    init: () => ({ volume: randInt(40, 60), mute: false, protect: false, temperature_c: rand(25, 30), power_w: 3 }),
    config: () => ({ network: { dhcp: false, vlan: 120 }, channels: 4, bridge_mode: false, limiter_db: -3 }),
    tick(d, env) {
      const s = d.state;
      s.temperature_c = round(walk(s.temperature_c, 0.5, 18, 95, d.power === 'on' ? (env.occupied ? 52 : 40) : env.ambient), 1);
      s.protect = s.temperature_c > 80;
      s.power_w = round(powerDraw(d) * (env.occupied ? 1 : 0.4), 1);
    },
    command(d, name, p) {
      const s = d.state;
      if (name === 'power_on') { d.power = 'on'; return 'Amplifier on'; }
      if (name === 'power_off') { d.power = 'off'; return 'Amplifier off'; }
      if (name === 'set_volume') { s.volume = clamp(Number(p.level), 0, 100); return `Volume ${s.volume}%`; }
      if (name === 'mute_on') { s.mute = true; return 'Muted'; }
      if (name === 'mute_off') { s.mute = false; return 'Unmuted'; }
    },
    checks: (d) => [fnCheck('output', 'Output channels', !d.state.protect && chance(0.998), d.state.protect ? 'Thermal protect active' : 'All channels nominal', true)],
  },

  wireless_presentation: {
    label: 'Wireless Presentation', icon: 'cast', powerable: false, power: { on: 12, standby: 12 },
    telemetry: [bool('sharing', 'Sharing'), num('clients', 'Connected clients', ''), str('room_code', 'Room code')],
    commands: () => [cmd('disconnect_all', 'Disconnect all clients'), cmd('new_code', 'Rotate room code'), REBOOT],
    init: () => ({ sharing: false, clients: 0, room_code: String(randInt(1000, 9999)) }),
    config: () => ({ network: { dhcp: true, wifi_ap: false }, moderation: false, airplay: true, miracast: true, guest_access: true }),
    tick(d, env) {
      const s = d.state;
      if (env.occupied) { if (chance(0.05)) { s.clients = randInt(1, 3); s.sharing = s.clients > 0; } }
      else { s.clients = 0; s.sharing = false; }
    },
    command(d, name) {
      if (name === 'disconnect_all') { d.state.clients = 0; d.state.sharing = false; return 'All clients disconnected'; }
      if (name === 'new_code') { d.state.room_code = String(randInt(1000, 9999)); return `New code ${d.state.room_code}`; }
    },
    checks: () => [fnCheck('share', 'Screen-share receiver', chance(0.985), 'Receiver accepting connections')],
  },
};

export const CATEGORY_LIST = Object.entries(CATEGORIES).map(([key, c]) => ({ key, label: c.label, icon: c.icon, powerable: c.powerable }));

export function commandsFor(category, driver) {
  const c = CATEGORIES[category];
  if (!c) return [];
  return typeof c.commands === 'function' ? c.commands(driver) : c.commands;
}
