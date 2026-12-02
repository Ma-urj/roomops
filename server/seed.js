// Demo estate generator: three customer organizations, ~40 rooms, ~300 devices,
// and 60 days of operational history (alerts, tickets, usage, energy, readiness).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate, closeAndDelete, tx, insert, run, get, all, setSetting, UPLOAD_DIR } from './lib/db.js';
import { hashPassword } from './lib/auth.js';
import { CATEGORIES, commandsFor } from './domain/categories.js';
import { DRIVER_LIBRARY } from './domain/drivers.js';
import { now, DAY, HOUR, MIN, rand, randInt, pick, chance, round, dayKey, startOfDay, hash01, token, macAddress, clamp } from './lib/util.js';

export const DEMO_PASSWORD = 'demo1234';

const ORGS = [
  {
    name: 'Northwind Traders', slug: 'northwind', industry: 'Corporate', contact_name: 'Facilities IT', contact_email: 'workplace-it@northwind.example', sla_tier: 'premium',
    branding: { product_name: 'Northwind Workplace Tech', accent: '#0d9488' }, platform: 'Microsoft Teams',
    prefer: { display: ['Samsung', 'LG'], codec: ['Logitech', 'Yealink'], camera: ['Logitech', 'Huddly'], microphone: ['Shure'], dsp: ['Biamp', 'Shure'], controller: ['Crestron'], touch_panel: ['Crestron', 'Logitech'], pdu: ['APC'], switcher: ['Crestron'], pc: ['Lenovo'] },
    sites: [
      { name: 'Seattle HQ', city: 'Seattle', country: 'United States', address: '1200 Westlake Ave N', timezone: 'America/Los_Angeles', lat: 47.63, lng: -122.34,
        buildings: [
          { name: 'Tower A', floors: 12, rooms: [['Rainier', 'boardroom', 20, 12], ['Olympic', 'conference', 12, 8], ['Cascade', 'conference', 10, 8], ['Puget', 'conference', 8, 7], ['Orcas', 'huddle', 5, 7], ['Whidbey', 'huddle', 4, 6], ['Bainbridge', 'huddle', 4, 6], ['Snoqualmie', 'training', 24, 3], ['Baker', 'conference', 10, 5], ['Adams', 'huddle', 6, 5]] },
          { name: 'Tower B', floors: 6, rooms: [['Discovery', 'conference', 12, 4], ['Alki', 'huddle', 4, 4], ['Golden Gardens', 'huddle', 5, 3], ['Commons', 'auditorium', 150, 1], ['Lake Union', 'conference', 10, 2]] },
        ] },
      { name: 'London Office', city: 'London', country: 'United Kingdom', address: '30 Bankside', timezone: 'Europe/London', lat: 51.507, lng: -0.099,
        buildings: [
          { name: 'Riverside House', floors: 4, rooms: [['Thames', 'boardroom', 16, 4], ['Kew', 'conference', 8, 3], ['Greenwich', 'conference', 10, 3], ['Camden', 'huddle', 4, 2], ['Soho', 'huddle', 5, 2]] },
        ] },
    ],
  },
  {
    name: 'Contoso University', slug: 'contoso', industry: 'Higher Education', contact_name: 'Classroom Technology Services', contact_email: 'cts@contoso.example', sla_tier: 'standard',
    branding: { product_name: 'Contoso Classroom Tech', accent: '#7c3aed' }, platform: 'Zoom Rooms',
    prefer: { display: ['NEC', 'Sony'], projector: ['Epson', 'Panasonic', 'NEC'], codec: ['Poly', 'Neat'], camera: ['Sony', 'AVer', 'Poly'], microphone: ['Sennheiser', 'Shure'], dsp: ['QSC', 'Biamp'], controller: ['Extron', 'Crestron'], touch_panel: ['Extron'], pdu: ['WattBox', 'Panamax'], switcher: ['Extron', 'Kramer'], pc: ['Dell', 'HP'], wireless_presentation: ['Mersive'] },
    sites: [
      { name: 'Main Campus', city: 'Boston', country: 'United States', address: '77 University Way', timezone: 'America/New_York', lat: 42.36, lng: -71.09,
        buildings: [
          { name: 'Science Hall', floors: 4, rooms: [['SH 101', 'lecture', 180, 1], ['SH 110', 'classroom', 40, 1], ['SH 204', 'classroom', 36, 2], ['SH 210', 'classroom', 30, 2], ['SH 305 Lab', 'training', 24, 3], ['SH 401 Seminar', 'conference', 14, 4]] },
          { name: 'Library', floors: 3, rooms: [['LIB Study 1', 'huddle', 6, 1], ['LIB Study 2', 'huddle', 6, 1], ['LIB Media Lab', 'training', 20, 2], ['LIB Reading Room', 'classroom', 50, 3]] },
          { name: 'Lecture Center', floors: 2, rooms: [['LC Auditorium', 'auditorium', 400, 1], ['LC 120', 'lecture', 120, 1], ['LC 140', 'lecture', 120, 1], ['LC 210', 'classroom', 45, 2]] },
        ] },
    ],
  },
  {
    name: 'Fabrikam Health', slug: 'fabrikam', industry: 'Healthcare', contact_name: 'Clinical Technology', contact_email: 'clinical-tech@fabrikam.example', sla_tier: 'premium',
    branding: { product_name: 'Fabrikam Clinical AV', accent: '#2563eb' }, platform: 'Webex',
    prefer: { display: ['LG', 'Samsung', 'Microsoft'], codec: ['Cisco', 'Poly'], camera: ['Poly', 'Logitech'], microphone: ['Audio-Technica', 'Shure'], dsp: ['Shure', 'QSC'], controller: ['AMX', 'Crestron'], touch_panel: ['Crestron'], pdu: ['APC'], pc: ['HP'] },
    sites: [
      { name: 'Fabrikam Medical Center', city: 'Chicago', country: 'United States', address: '900 Lakeshore Dr', timezone: 'America/Chicago', lat: 41.89, lng: -87.62,
        buildings: [
          { name: 'Pavilion', floors: 6, rooms: [['Board Room', 'boardroom', 18, 6], ['Tumor Board', 'conference', 14, 5], ['Telehealth 1', 'telehealth', 2, 3], ['Telehealth 2', 'telehealth', 2, 3], ['Telehealth 3', 'telehealth', 2, 3], ['Nursing Huddle', 'huddle', 6, 4], ['Grand Rounds', 'lecture', 90, 1], ['Family Consult', 'huddle', 5, 2]] },
        ] },
    ],
  },
];

const BUNDLES = {
  huddle: ['display', 'codec', 'touch_panel', 'usb'],
  conference: ['display', 'codec', 'camera', 'microphone', 'dsp', 'touch_panel', 'pdu', 'occupancy_sensor'],
  boardroom: ['display', 'display', 'codec', 'camera', 'camera', 'microphone', 'microphone', 'dsp', 'amplifier', 'controller', 'touch_panel', 'switcher', 'pdu', 'lighting', 'shades', 'occupancy_sensor', 'network_switch'],
  classroom: ['projector', 'pc', 'controller', 'touch_panel', 'dsp', 'microphone:w', 'camera', 'amplifier', 'wireless_presentation', 'pdu', 'usb:doc'],
  lecture: ['projector', 'projector', 'pc', 'controller', 'touch_panel', 'switcher', 'dsp', 'microphone:w', 'microphone', 'amplifier', 'camera', 'lighting', 'pdu', 'network_switch'],
  training: ['display', 'display', 'pc', 'wireless_presentation', 'touch_panel', 'controller', 'dsp', 'microphone', 'pdu', 'occupancy_sensor'],
  telehealth: ['display', 'codec', 'camera', 'pc', 'usb'],
  auditorium: ['projector', 'projector', 'switcher', 'dsp', 'microphone:w', 'microphone:w', 'microphone', 'amplifier', 'amplifier', 'camera', 'camera', 'controller', 'touch_panel', 'lighting', 'pdu', 'network_switch'],
};
const SHORT = { display: 'Display', projector: 'Projector', camera: 'Camera', microphone: 'Mic', dsp: 'DSP', codec: 'Room System', controller: 'Controller', touch_panel: 'Touch Panel',
  switcher: 'Switcher', pdu: 'PDU', pc: 'Room PC', usb: 'USB', network_switch: 'Network Switch', lighting: 'Lighting', shades: 'Shades', occupancy_sensor: 'Occupancy Sensor', amplifier: 'Amplifier', wireless_presentation: 'Wireless Share' };
const COST = { display: [1800, 7500], projector: [3500, 14000], camera: [900, 4500], microphone: [600, 3800], dsp: [1500, 9000], codec: [3000, 12000], controller: [1500, 4500],
  touch_panel: [700, 2200], switcher: [2500, 15000], pdu: [600, 1500], pc: [900, 1600], usb: [150, 1000], network_switch: [1200, 4000], lighting: [2000, 6000], shades: [1500, 4000],
  occupancy_sensor: [200, 900], amplifier: [900, 3500], wireless_presentation: [900, 2500] };
const PDU_FED = new Set(['display', 'projector', 'codec', 'dsp', 'amplifier', 'switcher', 'controller', 'pc', 'wireless_presentation']);
const PEOPLE = ['Avery Chen', 'Blake Patel', 'Cameron Diaz-Ruiz', 'Dana Okafor', 'Elliot Novak', 'Frankie Moreau', 'Gray Takahashi', 'Harper Singh', 'Indigo Walsh', 'Jules Haddad', 'Kai Andersen', 'Logan Brooks', 'Morgan Ito', 'Noor Rahman', 'Parker Quinn', 'Reese Kowalski', 'Rowan Ellis', 'Sky Delgado', 'Taylor Nguyen', 'Emerson Fox'];
const TITLES = {
  Corporate: ['Weekly Staff Sync', 'Q4 Planning', 'Product Review', 'Customer Call — Litware', '1:1', 'Design Critique', 'All-Hands Prep', 'Sales Pipeline Review', 'Interview Loop', 'Vendor Briefing', 'Sprint Retro', 'Budget Review'],
  'Higher Education': ['BIO 201 Lecture', 'CHEM 110 Lab Briefing', 'Faculty Senate', 'PHYS 150', 'Thesis Defense', 'Study Group', 'CS 101 Recitation', 'Department Meeting', 'Guest Lecture', 'ECON 220', 'Office Hours', 'Admissions Info Session'],
  Healthcare: ['Tumor Board', 'Patient Consult (Telehealth)', 'Morning Huddle', 'Grand Rounds', 'Care Coordination', 'Family Conference', 'Quality Committee', 'Residents Teaching', 'Pharmacy Review', 'Shift Handoff'],
};

let ipCounter = 0;

export function seedIfEmpty() {
  migrate();
  if (!get('SELECT id FROM users LIMIT 1')) seed();
}

export function seed() {
  const t0 = Date.now();
  const T = now();
  tx(() => {
    // ---- settings ----
    setSetting('product_name', 'RoomOps');
    setSetting('accent', '#5b6cff');
    setSetting('support_email', 'av-support@example.com');
    setSetting('energy_cost_kwh', 0.16);
    setSetting('co2_kg_per_kwh', 0.39);
    setSetting('currency', 'USD');
    setSetting('business_hours', { start: 8, end: 18, days: [1, 2, 3, 4, 5] });
    setSetting('sla_hours', { critical: 4, high: 8, medium: 24, low: 72 });
    setSetting('sim_fault_rate', 1);
    setSetting('labor_rate', 85);
    setSetting('truck_roll_cost', 165);
    setSetting('automation_since', dayKey(T - 30 * DAY));
    setSetting('auto_release_no_shows', true);

    // ---- drivers ----
    const driverIds = [];
    for (const d of DRIVER_LIBRARY) {
      const cat = CATEGORIES[d.category];
      const id = insert('drivers', {
        manufacturer: d.manufacturer, model: d.model, category: d.category, protocol: d.protocol, version: `${randInt(1, 3)}.${randInt(0, 9)}.${randInt(0, 20)}`,
        firmware_latest: d.firmware_latest, firmware_versions: d.firmware_versions, description: `${cat.label} driver for ${d.manufacturer} ${d.model} using ${d.protocol}.`,
        custom: 0, commands: commandsFor(d.category, d), telemetry: cat.telemetry, options: d.options || {},
        power_on_w: d.power_on_w ?? cat.power.on, power_standby_w: d.power_standby_w ?? cat.power.standby, rated_life_h: d.rated_life_h ?? null, created_at: T - 400 * DAY,
      });
      driverIds.push({ id, ...d });
    }

    // ---- users ----
    const users = [
      { org_id: null, name: 'Alex Morgan', email: 'admin@roomops.local', role: 'admin', title: 'Platform Administrator' },
      { org_id: null, name: 'Sam Rivera', email: 'tech@roomops.local', role: 'technician', title: 'NOC Technician' },
      { org_id: null, name: 'Riley Park', email: 'ops@roomops.local', role: 'manager', title: 'Service Delivery Manager' },
    ];

    // ---- organizations / estate ----
    const allRooms = [];
    const allDevices = [];
    ORGS.forEach((o, oi) => {
      const orgId = insert('organizations', { name: o.name, slug: o.slug, industry: o.industry, contact_name: o.contact_name, contact_email: o.contact_email,
        sla_tier: o.sla_tier, branding: o.branding, created_at: T - 380 * DAY });
      o.id = orgId;
      o.sites.forEach((s, si) => {
        const siteId = insert('sites', { org_id: orgId, name: s.name, address: s.address, city: s.city, country: s.country, timezone: s.timezone, lat: s.lat, lng: s.lng, created_at: T - 370 * DAY });
        const gwId = insert('gateways', { site_id: siteId, org_id: orgId, name: `GW-${s.city.slice(0, 3).toUpperCase()}-01`, hostname: `gw-${o.slug}-${si + 1}.local`,
          ip: `10.${oi + 1}${si}.0.10`, version: pick(['4.2.1', '4.2.3', '4.3.0']), status: 'online', cpu: rand(10, 25), memory: rand(30, 50), uptime_s: randInt(86400, 86400 * 60), last_seen: T, created_at: T - 365 * DAY });
        s.buildings.forEach((b) => {
          const buildingId = insert('buildings', { site_id: siteId, org_id: orgId, name: b.name, floors: b.floors, created_at: T - 365 * DAY });
          b.rooms.forEach(([name, type, capacity, floor], ri) => {
            const hasCodec = BUNDLES[type].includes('codec');
            const platform = hasCodec ? (o.platform === 'Webex' && ri % 3 === 1 ? 'Zoom Rooms' : o.platform) : 'None';
            const roomId = insert('rooms', { org_id: orgId, site_id: siteId, building_id: buildingId, name, floor, type, capacity, platform,
              panel_token: token(12), panel_layout: {}, tags: [o.industry.toLowerCase()], created_at: T - 360 * DAY });
            const room = { id: roomId, org_id: orgId, site_id: siteId, name, type, capacity, platform, org: o };
            allRooms.push(room);
            const devs = createRoomDevices(room, o, driverIds, gwId, oi, si, T);
            allDevices.push(...devs);
          });
        });
      });
      if (oi === 0) users.push({ org_id: orgId, name: 'Jordan Lee', email: 'manager@northwind.example', role: 'manager', title: 'Workplace Technology Lead' });
      if (oi === 1) users.push({ org_id: orgId, name: 'Casey Kim', email: 'viewer@contoso.example', role: 'viewer', title: 'Associate Dean, Operations' });
      if (oi === 2) users.push({ org_id: orgId, name: 'Quinn Adebayo', email: 'tech@fabrikam.example', role: 'technician', title: 'Clinical AV Technician' });
    });
    const pwHash = hashPassword(DEMO_PASSWORD);
    const userIds = users.map((u) => insert('users', { ...u, password_hash: pwHash, active: 1, preferences: {}, created_at: T - 300 * DAY, notif_read_at: T - HOUR }));

    // ---- alert rules ----
    const rules = [
      { name: 'Device offline', type: 'offline', severity: 'critical', duration_s: 60, description: 'Device has not responded for 60 seconds.', notify: ['in_app'] },
      { name: 'High operating temperature', type: 'metric', metric: 'temperature_c', operator: '>', threshold: '70', severity: 'major', duration_s: 30, description: 'Hardware temperature above 70°C.', notify: ['in_app'] },
      { name: 'Conferencing system not registered', type: 'metric', category: 'codec', metric: 'registered', operator: '==', threshold: 'false', severity: 'major', duration_s: 30, description: 'Room system signed out of its cloud service — meetings will fail.', notify: ['in_app', 'teams'] },
      { name: 'Projector lamp near end of life', type: 'metric', category: 'projector', metric: 'lamp_pct', operator: '>', threshold: '90', severity: 'warning', auto_ticket: 1, description: 'Lamp has used more than 90% of rated life.' },
      { name: 'Control program stopped', type: 'metric', category: 'controller', metric: 'program', operator: '==', threshold: 'Stopped', severity: 'critical', description: 'Room control program is not running — panels will not work.', notify: ['in_app'] },
      { name: 'Room PC disk almost full', type: 'metric', category: 'pc', metric: 'disk_pct', operator: '>', threshold: '90', severity: 'warning', description: 'Disk usage above 90%.' },
      { name: 'Wireless mic battery low', type: 'metric', category: 'microphone', metric: 'battery_pct', operator: '<', threshold: '15', severity: 'warning', description: 'Battery below 15%.' },
      { name: 'USB peripheral disconnected', type: 'metric', category: 'usb', metric: 'connected', operator: '==', threshold: 'false', severity: 'major', duration_s: 60, description: 'Peripheral no longer enumerated by the room PC.' },
      { name: 'Amplifier in protect mode', type: 'metric', category: 'amplifier', metric: 'protect', operator: '==', threshold: 'true', severity: 'critical', description: 'Amplifier shut outputs down to protect itself.' },
      { name: 'PoE budget nearly exhausted', type: 'metric', category: 'network_switch', metric: 'poe_used_w', operator: '>', threshold: '210', severity: 'warning', duration_s: 120, description: 'PoE draw above 210 W.' },
      { name: 'Configuration drift', type: 'drift', severity: 'warning', description: 'Device configuration differs from its approved baseline.' },
      { name: 'Warranty expiring', type: 'warranty', threshold: '45', severity: 'info', description: 'Manufacturer warranty expires within 45 days.' },
      { name: 'Firmware out of date', type: 'firmware', severity: 'info', enabled: 0, description: 'Device firmware is behind the latest driver-certified version.' },
      { name: 'Room readiness failed', type: 'readiness', severity: 'major', description: 'A room failed a critical readiness check.', notify: ['in_app'] },
    ];
    const ruleIds = {};
    for (const r of rules) {
      ruleIds[r.name] = insert('alert_rules', { org_id: null, name: r.name, description: r.description, enabled: r.enabled ?? 1, severity: r.severity, type: r.type,
        category: r.category || null, metric: r.metric || null, operator: r.operator || null, threshold: r.threshold ?? null, duration_s: r.duration_s || 0,
        auto_resolve: 1, auto_ticket: r.auto_ticket || 0, notify: r.notify || [], created_at: T - 200 * DAY });
    }

    // ---- workflows ----
    const wf = (o) => insert('workflows', { org_id: null, enabled: 1, created_by: 'Alex Morgan', created_at: T - 40 * DAY, updated_at: T - 10 * DAY, hook_token: token(16), run_count: 0, ...o });
    const wfSelfHeal = wf({ name: 'Self-heal: power-cycle offline equipment', category: 'self-healing',
      description: 'When a display, codec, projector or controller goes offline, cycle its PDU outlet, verify recovery, and only open a ticket if it stays down.',
      trigger: { type: 'alert', rule_id: ruleIds['Device offline'], severity: [] },
      steps: [
        { type: 'notify', channel: 'in_app', subject: 'Self-heal started: {{device.name}}', message: 'Attempting automatic recovery in {{room.name}}.' },
        { type: 'power_cycle', target: 'trigger_device' },
        { type: 'delay', seconds: 45 },
        { type: 'check_device', target: 'trigger_device', expect: 'online' },
        { type: 'resolve_alert', when: 'check_passed', resolution: 'Recovered automatically by PDU power-cycle' },
        { type: 'notify', when: 'check_passed', channel: 'in_app', subject: 'Self-healed: {{device.name}}', message: '{{device.name}} in {{room.name}} recovered without a site visit.' },
        { type: 'create_ticket', when: 'check_failed', priority: 'high', title: '{{device.name}} offline — automatic recovery failed', description: 'Device in {{room.name}} ({{site.name}}) did not recover after a PDU power-cycle. Dispatch a technician.' },
        { type: 'notify', when: 'check_failed', channel: 'teams', subject: 'Dispatch needed: {{device.name}}', message: 'Self-heal failed in {{room.name}}. A ticket has been opened.' },
      ] });
    const wfCodec = wf({ name: 'Self-heal: re-register conferencing system', category: 'self-healing',
      description: 'Restart the meeting app when a room system signs out of Teams/Zoom/Webex; reboot if that fails.',
      trigger: { type: 'alert', rule_id: ruleIds['Conferencing system not registered'] },
      steps: [
        { type: 'device_command', target: 'trigger_device', command: 'restart_app' },
        { type: 'delay', seconds: 15 },
        { type: 'check_device', target: 'trigger_device', metric: 'registered', operator: '==', value: 'true' },
        { type: 'resolve_alert', when: 'check_passed', resolution: 'Meeting app restarted and re-registered' },
        { type: 'device_command', when: 'check_failed', target: 'trigger_device', command: 'reboot' },
        { type: 'create_ticket', when: 'check_failed', priority: 'high', title: '{{device.name}} cannot register to cloud service' },
      ] });
    const wfWake = wf({ name: 'Wake rooms 5 minutes before meetings', category: 'automation',
      description: 'Power on displays, conferencing and lighting ahead of each booked meeting so rooms are ready when people walk in.',
      trigger: { type: 'booking_start', offset_min: -5 },
      steps: [{ type: 'room_power', target: 'trigger_room', state: 'on' }, { type: 'device_command', target: 'room_category', category: 'camera', command: 'recall_preset', params: { preset: 'Wide' } }] });
    const wfVacant = wf({ name: 'Power down vacant rooms', category: 'energy',
      description: 'If a room has been empty for 15 minutes with equipment still on, switch it off.',
      trigger: { type: 'occupancy_vacant', after_min: 15, only_if_powered: true },
      steps: [{ type: 'room_power', target: 'trigger_room', state: 'off' }] });
    const wfNight = wf({ name: 'After-hours shutdown', category: 'energy',
      description: 'Every evening at 20:00, power down every room in scope and report.',
      trigger: { type: 'schedule', cron: '0 20 * * *' },
      steps: [{ type: 'room_power', target: 'scope', state: 'off' }, { type: 'notify', channel: 'in_app', subject: 'After-hours shutdown complete', message: 'All rooms powered down at {{now}}.' }] });
    const wfHelp = wf({ name: 'Help button escalation', category: 'support',
      description: 'Notify the AV team in Teams and in-console when someone presses Help on a room panel.',
      trigger: { type: 'help_request' },
      steps: [{ type: 'notify', channel: 'teams', subject: 'Help requested: {{room.name}}', message: 'A user in {{room.name}} ({{site.name}}) needs assistance.' }, { type: 'notify', channel: 'in_app', subject: 'Help requested: {{room.name}}', message: 'Open Remote Support to respond.', severity: 'warning' }] });
    const wfReady = wf({ name: 'Readiness failure dispatch', category: 'support',
      description: 'Open a ticket and email the AV team when a room fails its readiness test.',
      trigger: { type: 'readiness_failed' },
      steps: [{ type: 'create_ticket', priority: 'medium', title: '{{room.name}} is not meeting-ready', description: 'Automated readiness test failed. Review the readiness report for {{room.name}}.' },
        { type: 'notify', channel: 'email', to: 'av-team@example.com', subject: '{{room.name}} failed readiness', message: 'See RoomOps for details.' }] });
    const wfClass = wf({ name: 'Classroom start of day', category: 'automation', org_id: ORGS[1].id,
      description: 'Warm up classroom and lecture hall projectors at 07:45 on weekdays.',
      trigger: { type: 'schedule', cron: '45 7 * * 1-5', scope: { room_types: ['classroom', 'lecture'] } },
      steps: [{ type: 'room_power', target: 'scope', state: 'on' }, { type: 'run_readiness', target: 'scope' }] });
    wf({ name: 'Weekly controller reboot', category: 'maintenance', enabled: 0,
      description: 'Reboot every control processor on Sunday at 03:00 to clear memory growth.',
      trigger: { type: 'schedule', cron: '0 3 * * 0' },
      steps: [{ type: 'device_command', target: 'scope_category', category: 'controller', command: 'reboot' }] });
    const workflowIds = [wfSelfHeal, wfCodec, wfWake, wfVacant, wfNight, wfHelp, wfReady, wfClass];

    // ---- readiness profiles ----
    insert('readiness_profiles', { org_id: null, name: 'Daily pre-open sweep', description: 'Full end-to-end test of every room before the business day.', enabled: 1, schedule: '0 7 * * 1-5', before_meeting_min: null, scope: {}, checks: ['connectivity', 'control', 'functional'], created_at: T - 60 * DAY, last_run_at: startOfDay(T) + 7 * HOUR });
    insert('readiness_profiles', { org_id: null, name: 'Pre-meeting check — boardrooms', description: 'Test executive rooms 15 minutes before every booked meeting.', enabled: 1, schedule: null, before_meeting_min: 15, scope: { room_types: ['boardroom'] }, checks: ['connectivity', 'control', 'functional'], created_at: T - 45 * DAY });
    insert('readiness_profiles', { org_id: null, name: 'Hourly connectivity sweep', description: 'Lightweight reachability and control check across all rooms.', enabled: 0, schedule: '0 * * * *', before_meeting_min: null, scope: {}, checks: ['connectivity', 'control'], created_at: T - 45 * DAY });

    // ---- integrations ----
    const integ = (type, name, enabled, config) => insert('integrations', { org_id: null, type, name, enabled, config, last_status: enabled ? 'simulated' : null, created_at: T - 90 * DAY });
    integ('servicenow', 'ServiceNow (Demo)', 1, { mode: 'simulate', instance_url: 'https://example.service-now.com', username: 'roomops.integration', assignment_group: 'AV Support' });
    integ('teams', 'AV Team channel', 1, { mode: 'simulate', webhook_url: '' });
    integ('email', 'Email relay', 1, { mode: 'simulate', from_address: 'roomops@example.com', default_to: 'av-team@example.com' });
    integ('m365_calendar', 'Microsoft 365 room calendars', 1, { mode: 'simulate', tenant_id: 'contoso.onmicrosoft.com' });
    integ('teams_rooms', 'Teams Rooms Pro', 1, { mode: 'simulate' });
    integ('zoom_rooms', 'Zoom Rooms', 1, { mode: 'simulate' });
    integ('poly_lens', 'Poly Lens', 1, { mode: 'simulate' });
    integ('slack', 'Slack #av-ops', 0, { webhook_url: '' });
    integ('webhook', 'SIEM webhook', 0, { url: '' });

    // ---- bookings (−7 … +14 days) ----
    seedBookings(allRooms, T);
    // ---- history ----
    seedRoomDaily(allRooms, T);
    seedTodayRoomDaily(T);
    seedDeviceDaily(allDevices, T);
    const alertHist = seedAlertHistory(allDevices, allRooms, ruleIds, T);
    seedTickets(allDevices, allRooms, alertHist, userIds, T);
    seedReadinessHistory(allRooms, T);
    seedWorkflowRuns(workflowIds, allDevices, allRooms, T);
    seedMetrics(allDevices, allRooms, T);
    seedMisc(allDevices, allRooms, driverIds, T, userIds);
  });
  console.log(`[seed] demo estate generated in ${Date.now() - t0} ms`);
}

function chooseDriver(cat, variant, o, drivers, salt) {
  let pool = drivers.filter((d) => d.category === cat);
  if (cat === 'microphone') pool = pool.filter((d) => (variant === 'w') === !!d.options?.wireless);
  if (cat === 'usb') pool = pool.filter((d) => (variant === 'doc' ? d.options?.usb_type === 'Document camera' : d.options?.usb_type !== 'Document camera'));
  const pref = o.prefer[cat];
  if (pref) { const p = pool.filter((d) => pref.includes(d.manufacturer)); if (p.length) pool = p; }
  if (cat === 'codec') { const p = pool.filter((d) => d.options?.platform === o.platform); if (p.length) pool = p; }
  return pool[Math.floor(hash01(salt) * pool.length)];
}

function createRoomDevices(room, o, drivers, gwId, oi, si, T) {
  const bundle = BUNDLES[room.type];
  const counts = {};
  bundle.forEach((b) => { const c = b.split(':')[0]; counts[c] = (counts[c] || 0) + 1; });
  const seen = {};
  const devices = [];
  const subnet = `10.${oi + 1}${si}.${(ipCounter++ % 250) + 1}`;
  bundle.forEach((entry, idx) => {
    const [cat, variant] = entry.split(':');
    seen[cat] = (seen[cat] || 0) + 1;
    const drv = chooseDriver(cat, variant, o, drivers, room.name + entry + idx);
    if (!drv) return;
    const catDef = CATEGORIES[cat];
    const suffix = counts[cat] > 1 ? (cat === 'display' && counts[cat] === 2 ? (seen[cat] === 1 ? ' L' : ' R') : ` ${seen[cat]}`) : '';
    let label = SHORT[cat];
    if (cat === 'usb') label = drv.options?.usb_type === 'Document camera' ? 'Document Camera' : drv.options?.usb_type === 'Camera' ? 'USB Camera' : 'Speakerphone';
    if (cat === 'microphone' && drv.options?.wireless) label = 'Wireless Mic';
    const name = `${room.name} ${label}${suffix}`;
    const ageDays = randInt(120, 2400);
    const purchase = T - ageDays * DAY;
    const firmware = chance(0.72) ? drv.firmware_latest : drv.firmware_versions[Math.max(0, drv.firmware_versions.length - 2)];
    const state = catDef.init(drv, room);
    const config = catDef.config(drv);
    const powered = catDef.powerable ? 'off' : 'on';
    const [cmin, cmax] = COST[cat] || [500, 2000];
    const id = insert('devices', {
      org_id: room.org_id, site_id: room.site_id, room_id: room.id, driver_id: drv.id, gateway_id: gwId, name, category: cat, manufacturer: drv.manufacturer, model: drv.model,
      serial: `${drv.manufacturer.slice(0, 3).toUpperCase()}${randInt(10000000, 99999999)}`, mac: macAddress(), ip: `${subnet}.${idx + 11}`, firmware,
      status: 'online', status_since: T - randInt(1, 30) * DAY, power: powered, state, config, baseline_config: config, monitored: 1, maintenance: 0,
      asset_tag: `AV-${o.slug.slice(0, 3).toUpperCase()}-${String(10000 + ipCounter * 20 + idx)}`, purchase_date: dayKey(purchase),
      purchase_cost: round(rand(cmin, cmax), 0), warranty_expiry: dayKey(purchase + 3 * 365 * DAY), eol_date: dayKey(purchase + 7 * 365 * DAY),
      vendor: pick(['AVI-SPL', 'Diversified', 'Ford AV', 'CDW', 'Insight']), last_seen: T, created_at: purchase,
    });
    devices.push({ id, cat, name, room, drv, state, config });
  });
  // map PDU outlets to the equipment they feed
  const pdu = devices.find((d) => d.cat === 'pdu');
  if (pdu) {
    let n = 0;
    for (const d of devices) {
      if (!PDU_FED.has(d.cat) || n >= pdu.state.outlets.length) continue;
      const o = pdu.state.outlets[n++];
      o.device_id = d.id;
      o.name = d.name.replace(room.name + ' ', '');
      d.config.pdu_outlet = o.n;
      run('UPDATE devices SET config = ?, baseline_config = ? WHERE id = ?', d.config, d.config, d.id);
    }
    run('UPDATE devices SET state = ? WHERE id = ?', pdu.state, pdu.id);
  }
  return devices;
}

function seedBookings(rooms, T) {
  const today = startOfDay(T);
  for (const room of rooms) {
    const industry = room.org.industry;
    for (let day = -7; day <= 14; day++) {
      const dayStart = today + day * DAY;
      const dow = new Date(dayStart).getDay();
      if (dow === 0 || dow === 6) continue;
      const perType = { huddle: [2, 5], conference: [3, 6], boardroom: [2, 4], classroom: [3, 4], lecture: [2, 4], training: [1, 2], telehealth: [4, 7], auditorium: [0, 2] }[room.type] || [2, 4];
      const n = randInt(perType[0], perType[1]);
      let cursor = dayStart + 8 * HOUR + randInt(0, 4) * 15 * MIN;
      for (let i = 0; i < n; i++) {
        const dur = room.type === 'classroom' || room.type === 'lecture' ? pick([50, 75, 90]) : room.type === 'telehealth' ? pick([20, 30, 45]) : room.type === 'training' ? pick([120, 180]) : pick([30, 30, 45, 60, 60, 90]);
        const start = cursor + randInt(0, 6) * 15 * MIN;
        const end = start + dur * MIN;
        if (end > dayStart + 18 * HOUR) break;
        const noShow = hash01('ns' + room.id + day + i) < (room.type === 'huddle' ? 0.18 : 0.1) ? 1 : 0;
        let status = 'scheduled';
        if (end <= T) status = noShow ? 'released' : 'completed';
        insert('bookings', { room_id: room.id, org_id: room.org_id, title: pick(TITLES[industry]), organizer: pick(PEOPLE), attendees: clamp(randInt(2, room.capacity), 1, room.capacity),
          start_at: start, end_at: end, source: room.org.slug === 'contoso' ? 'Google Workspace' : 'Microsoft 365', no_show: noShow, status, created_at: start - randInt(1, 14) * DAY });
        cursor = end + randInt(0, 3) * 15 * MIN;
      }
    }
  }
}

function seedRoomDaily(rooms, T) {
  const today = startOfDay(T);
  for (const room of rooms) {
    const popularity = 0.4 + hash01('pop' + room.id) * 0.9;
    for (let day = 60; day >= 1; day--) {
      const ts = today - day * DAY;
      const dow = new Date(ts).getDay();
      const weekend = dow === 0 || dow === 6;
      const base = { huddle: 4, conference: 4.5, boardroom: 3, classroom: 3.5, lecture: 3, training: 1.5, telehealth: 6, auditorium: 0.7 }[room.type] || 3;
      const meetings = weekend ? (chance(0.1) ? 1 : 0) : Math.max(0, Math.round(base * popularity + rand(-1.5, 1.5)));
      const avgDur = { classroom: 70, lecture: 75, training: 150, telehealth: 30, auditorium: 90 }[room.type] || 50;
      const booked = Math.round(meetings * avgDur * rand(0.8, 1.2));
      const noShows = Math.round(meetings * (room.type === 'huddle' ? 0.18 : 0.09) * rand(0, 2));
      const occupied = Math.round(Math.max(0, booked - noShows * avgDur) * rand(0.75, 0.95) + (weekend ? 0 : rand(0, 40)));
      const peak = meetings ? Math.round(Math.min(room.capacity * rand(0.5, 1.15), room.capacity + 3)) : 0;
      run('INSERT INTO room_daily (room_id, date, meetings, booked_min, occupied_min, no_shows, peak_people) VALUES (?,?,?,?,?,?,?)',
        room.id, dayKey(ts), Math.max(0, meetings - noShows), booked, occupied, noShows, peak);
    }
  }
}

function seedTodayRoomDaily(T) {
  // today's partial usage, derived from the meetings that already happened today
  for (const r of all(`SELECT room_id, SUM(CASE WHEN no_show = 0 THEN 1 ELSE 0 END) meetings, SUM(CASE WHEN no_show = 1 THEN 1 ELSE 0 END) no_shows,
      SUM((end_at - start_at) / 60000) booked, SUM(CASE WHEN no_show = 0 THEN (end_at - start_at) / 60000 ELSE 0 END) used, MAX(attendees) peak
      FROM bookings WHERE start_at >= ? AND end_at <= ? GROUP BY room_id`, startOfDay(T), T)) {
    run('INSERT INTO room_daily (room_id, date, meetings, booked_min, occupied_min, no_shows, peak_people) VALUES (?,?,?,?,?,?,?)',
      r.room_id, dayKey(T), r.meetings, Math.round(r.booked), Math.round(r.used * rand(0.78, 0.95)), r.no_shows, r.peak || 0);
  }
}

function seedDeviceDaily(devices, T) {
  const today = startOfDay(T);
  for (const d of devices) {
    const cat = CATEGORIES[d.cat];
    const onW = d.drv.power_on_w ?? cat.power.on;
    const sbW = d.drv.power_standby_w ?? cat.power.standby;
    const elapsed = Math.max(0.05, (T - today) / DAY);
    for (let day = 60; day >= 0; day--) {
      const ts = today - day * DAY;
      const dow = new Date(ts).getDay();
      const weekend = dow === 0 || dow === 6;
      const automated = day <= 30; // automation workflows went live 30 days ago
      const frac = day === 0 ? elapsed : 1;
      let onH;
      if (cat.powerable) {
        const meetingH = weekend ? 0 : rand(2.5, 6.5);
        const leftOnH = automated ? rand(0, 0.8) : (weekend ? rand(0, 6) : rand(2, 9));
        onH = Math.min(24, meetingH + leftOnH);
      } else onH = 24;
      const sampled = 86400;
      const outage = chance(automated ? 0.02 : 0.05) ? rand(300, automated ? 2400 : 14400) : 0;
      const energy = cat.powerable ? onH * onW + (24 - onH) * sbW : 24 * onW;
      run('INSERT INTO device_daily (device_id, date, on_s, energy_wh, online_s, sampled_s) VALUES (?,?,?,?,?,?)',
        d.id, dayKey(ts), Math.round(onH * 3600 * frac), round(energy * frac, 1), Math.round((sampled - outage) * frac), Math.round(sampled * frac));
    }
  }
}

function seedAlertHistory(devices, rooms, ruleIds, T) {
  const hist = [];
  const metricRules = [
    ['High operating temperature', ['display', 'projector', 'amplifier', 'switcher'], 'temperature_c', 'Temperature is 74.2 °C (rule: > 70)'],
    ['Conferencing system not registered', ['codec'], 'registered', 'Cloud registered is false (rule: == false)'],
    ['USB peripheral disconnected', ['usb'], 'connected', 'Connected is false (rule: == false)'],
    ['Wireless mic battery low', ['microphone'], 'battery_pct', 'Battery is 12 % (rule: < 15)'],
    ['Control program stopped', ['controller'], 'program', 'Program status is Stopped (rule: == Stopped)'],
    ['Room PC disk almost full', ['pc'], 'disk_pct', 'Disk used is 92 % (rule: > 90)'],
  ];
  const sevOf = { 'Device offline': 'critical', 'High operating temperature': 'major', 'Conferencing system not registered': 'major', 'USB peripheral disconnected': 'major',
    'Wireless mic battery low': 'warning', 'Control program stopped': 'critical', 'Room PC disk almost full': 'warning', 'Room readiness failed': 'major' };
  const techs = ['Sam Rivera', 'Quinn Adebayo', 'Riley Park'];
  // repeat offenders: a few devices that fail far more often
  const offenders = devices.filter((d) => ['display', 'codec', 'projector'].includes(d.cat)).sort(() => Math.random() - 0.5).slice(0, 4);
  for (let day = 60; day >= 1; day--) {
    const automated = day <= 30;
    const n = Math.round((automated ? 4 : 8) * rand(0.6, 1.4));
    for (let i = 0; i < n; i++) {
      const created = startOfDay(T) - day * DAY + randInt(6 * 60, 21 * 60) * MIN;
      let ruleName; let dev; let message;
      if (chance(0.55)) {
        ruleName = 'Device offline';
        dev = chance(0.25) ? pick(offenders) : pick(devices);
        message = `Unreachable — ${pick(['device not responding', 'network path down'])}`;
      } else {
        const [rn, cats, , msg] = pick(metricRules);
        const pool = devices.filter((d) => cats.includes(d.cat));
        if (!pool.length) continue;
        ruleName = rn; dev = pick(pool); message = msg;
      }
      let resolvedBy; let mttrMin;
      if (ruleName === 'Device offline' && automated && chance(0.68)) { resolvedBy = 'Workflow: Self-heal: power-cycle offline equipment'; mttrMin = rand(1.5, 4); }
      else if (ruleName === 'Conferencing system not registered' && automated && chance(0.75)) { resolvedBy = 'Workflow: Self-heal: re-register conferencing system'; mttrMin = rand(0.5, 2); }
      else if (chance(0.35)) { resolvedBy = 'Auto-cleared'; mttrMin = rand(3, 40); }
      else { resolvedBy = pick(techs); mttrMin = automated ? rand(25, 180) : rand(60, 480); }
      const resolved = created + mttrMin * MIN;
      const id = insert('alerts', { org_id: dev.room.org_id, rule_id: ruleIds[ruleName], device_id: dev.id, room_id: dev.room.id, severity: sevOf[ruleName], title: `${ruleName} — ${dev.name}`,
        message, status: 'resolved', created_at: created, updated_at: resolved, acknowledged_at: resolvedBy.startsWith('Workflow') || resolvedBy === 'Auto-cleared' ? null : created + Math.min(mttrMin, 15) * MIN,
        acknowledged_by: resolvedBy.startsWith('Workflow') || resolvedBy === 'Auto-cleared' ? null : resolvedBy, resolved_at: resolved, resolved_by: resolvedBy,
        resolution: resolvedBy.startsWith('Workflow') ? 'Recovered automatically' : resolvedBy === 'Auto-cleared' ? 'Condition returned to normal' : pick(['Reseated HDMI cable', 'Replaced power supply', 'Rebooted on site', 'Reconfigured network port', 'Firmware reapplied', 'Battery replaced']) });
      hist.push({ id, dev, created, resolved, ruleName, resolvedBy });
      if (ruleName === 'Device offline') {
        run('INSERT INTO device_events (device_id, room_id, org_id, ts, type, message, actor) VALUES (?,?,?,?,?,?,?)', dev.id, dev.room.id, dev.room.org_id, created - 60_000, 'status', 'Device went offline', 'system');
        run('INSERT INTO device_events (device_id, room_id, org_id, ts, type, message, actor) VALUES (?,?,?,?,?,?,?)', dev.id, dev.room.id, dev.room.org_id, resolved, 'status', 'Status changed offline → online', 'system');
      }
    }
  }
  return hist;
}

function seedTickets(devices, rooms, alertHist, userIds, T) {
  const manual = alertHist.filter((a) => !a.resolvedBy.startsWith('Workflow') && a.resolvedBy !== 'Auto-cleared').slice(-70);
  for (const a of manual.filter(() => chance(0.6))) {
    const id = insert('tickets', { org_id: a.dev.room.org_id, room_id: a.dev.room.id, device_id: a.dev.id, alert_id: a.id, title: `${a.ruleName} — ${a.dev.name}`, description: 'Created from alert.',
      priority: a.ruleName === 'Device offline' ? 'high' : 'medium', status: 'closed', category: 'Incident', source: 'alert', assignee_id: userIds[1], requester: 'Alert engine',
      external_system: 'ServiceNow', external_ref: 'INC' + String(randInt(1000000, 9999999)), sla_due: a.created + 8 * HOUR, created_at: a.created + 2 * MIN, updated_at: a.resolved, resolved_at: a.resolved });
    run('UPDATE tickets SET number = ? WHERE id = ?', 'RO-' + (10000 + id), id);
    run('UPDATE alerts SET ticket_id = ? WHERE id = ?', id, a.id);
    insert('ticket_comments', { ticket_id: id, author: 'Sam Rivera', user_id: userIds[1], body: 'On site — issue resolved, see alert resolution notes.', internal: 0, created_at: a.resolved });
  }
  const open = [
    { room: 'Commons', cat: 'projector', title: 'Left projector image flickering during town halls', priority: 'high', status: 'in_progress', source: 'manual', requester: 'Taylor Nguyen', comments: ['Flicker reproduced remotely on HDBaseT input. Ordering replacement receiver.', 'Receiver ETA Thursday; workaround: use HDMI1.'] },
    { room: 'SH 204', cat: 'microphone', title: 'Lecturer reports wireless mic dropouts', priority: 'medium', status: 'new', source: 'panel', requester: 'SH 204 touch panel', comments: [] },
    { room: 'Telehealth 2', cat: 'codec', title: 'Far-end cannot hear patient — audio routing', priority: 'critical', status: 'in_progress', source: 'support', requester: 'Remote support session', comments: ['Verified USB speakerphone enumerates; Webex selecting wrong default device. Pushing config fix.'] },
    { room: 'Kew', cat: 'display', title: 'Display shows "No signal" intermittently from table HDMI', priority: 'medium', status: 'on_hold', source: 'manual', requester: 'Harper Singh', comments: ['Waiting on facilities to access floor box.'] },
    { room: 'LC Auditorium', cat: 'amplifier', title: 'Schedule amplifier service before commencement', priority: 'low', status: 'new', source: 'manual', requester: 'Riley Park', comments: [] },
    { room: 'Rainier', cat: 'controller', title: 'Add "Hybrid lecture" preset to boardroom panel', priority: 'low', status: 'new', source: 'manual', requester: 'Jordan Lee', comments: [], category: 'Change request' },
  ];
  for (const o of open) {
    const room = rooms.find((r) => r.name === o.room);
    if (!room) continue;
    const dev = devices.find((d) => d.room.id === room.id && d.cat === o.cat);
    const created = T - randInt(2, 72) * HOUR;
    const sla = { critical: 4, high: 8, medium: 24, low: 72 }[o.priority];
    const id = insert('tickets', { org_id: room.org_id, room_id: room.id, device_id: dev?.id ?? null, title: o.title, description: o.title + '. Reported via ' + o.source + '.',
      priority: o.priority, status: o.status, category: o.category || 'Incident', source: o.source, assignee_id: o.status === 'new' ? null : userIds[1], requester: o.requester,
      external_system: 'ServiceNow', external_ref: 'INC' + String(randInt(1000000, 9999999)), sla_due: created + sla * HOUR, created_at: created, updated_at: created + HOUR });
    run('UPDATE tickets SET number = ? WHERE id = ?', 'RO-' + (10000 + id), id);
    o.comments.forEach((c, i) => insert('ticket_comments', { ticket_id: id, author: 'Sam Rivera', user_id: userIds[1], body: c, internal: i % 2, created_at: created + (i + 1) * HOUR }));
  }
}

function seedReadinessHistory(rooms, T) {
  for (const room of rooms) {
    const flaky = hash01('flaky' + room.id) < 0.2;
    for (let day = 14; day >= 1; day--) {
      const ts = startOfDay(T) - day * DAY + 7 * HOUR;
      const dow = new Date(ts).getDay();
      if (dow === 0 || dow === 6) continue;
      const r = Math.random();
      const status = flaky ? (r < 0.25 ? 'not_ready' : r < 0.5 ? 'degraded' : 'ready') : (r < 0.04 ? 'not_ready' : r < 0.14 ? 'degraded' : 'ready');
      const score = status === 'ready' ? 100 : status === 'degraded' ? randInt(86, 97) : randInt(62, 85);
      insert('readiness_results', { room_id: room.id, org_id: room.org_id, profile_id: 1, status, score, checks: [], duration_ms: randInt(4000, 15000), trigger: 'scheduled', run_at: ts });
    }
  }
}

function seedWorkflowRuns(workflowIds, devices, rooms, T) {
  const [selfHeal, codec, wake, vacant, night] = workflowIds;
  const add = (wfId, status, trig, log, startedAt) => {
    insert('workflow_runs', { workflow_id: wfId, org_id: trig.org_id ?? null, status, trigger_info: trig, log, started_at: startedAt, finished_at: startedAt + randInt(5, 70) * 1000 });
    run('UPDATE workflows SET run_count = run_count + 1, last_run_at = MAX(COALESCE(last_run_at,0), ?), last_status = ? WHERE id = ?', startedAt, status, wfId);
  };
  for (let i = 0; i < 26; i++) {
    const dev = pick(devices.filter((d) => ['display', 'codec', 'projector', 'controller'].includes(d.cat)));
    const ts = T - randInt(1, 7 * 24) * HOUR;
    const ok = chance(0.78);
    add(selfHeal, 'success', { type: 'alert', device_id: dev.id, device_name: dev.name, room_id: dev.room.id, room_name: dev.room.name, alert_title: `Device offline — ${dev.name}`, org_id: dev.room.org_id }, [
      { ts, step: 'trigger', status: 'ok', message: `Alert raised: Device offline — ${dev.name}` },
      { ts: ts + 500, step: '1. Send notification', status: 'ok', message: 'Notification sent via in_app' },
      { ts: ts + 900, step: '2. Power-cycle device (PDU)', status: 'ok', message: `${dev.name}: cycled ${dev.room.name} PDU outlet ${randInt(1, 6)}` },
      { ts: ts + 46000, step: '3. Wait', status: 'ok', message: 'Waited 45s' },
      { ts: ts + 46100, step: '4. Check device status', status: 'ok', message: ok ? 'All 1 device(s) are online ✔' : `Check failed: ${dev.name} is offline` },
      { ts: ts + 46200, step: '5. Resolve triggering alert', status: ok ? 'ok' : 'skipped', message: ok ? 'Alert resolved' : 'Condition not met (previous check did not pass)' },
      { ts: ts + 46300, step: '7. Create ticket', status: ok ? 'skipped' : 'ok', message: ok ? 'Condition not met (previous check passed)' : `Ticket RO-${randInt(10100, 10200)} created` },
    ], ts);
  }
  for (let i = 0; i < 8; i++) {
    const dev = pick(devices.filter((d) => d.cat === 'codec'));
    const ts = T - randInt(1, 7 * 24) * HOUR;
    add(codec, 'success', { type: 'alert', device_id: dev.id, device_name: dev.name, room_id: dev.room.id, room_name: dev.room.name, org_id: dev.room.org_id }, [
      { ts, step: 'trigger', status: 'ok', message: `Alert raised: Conferencing system not registered — ${dev.name}` },
      { ts: ts + 400, step: '1. Send device command', status: 'ok', message: '"restart_app" sent to 1 device(s)' },
      { ts: ts + 15500, step: '2. Wait', status: 'ok', message: 'Waited 15s' },
      { ts: ts + 15600, step: '3. Check device status', status: 'ok', message: 'registered == true on all 1 device(s) ✔' },
      { ts: ts + 15700, step: '4. Resolve triggering alert', status: 'ok', message: 'Alert resolved' },
    ], ts);
  }
  for (let i = 0; i < 40; i++) {
    const room = pick(rooms);
    const ts = T - randInt(1, 6 * 24) * HOUR;
    add(wake, 'success', { type: 'booking_start', room_id: room.id, room_name: room.name, booking_title: pick(TITLES[room.org.industry]), org_id: room.org_id }, [
      { ts, step: 'trigger', status: 'ok', message: `Meeting in ${room.name}` },
      { ts: ts + 300, step: '1. Room power on/off', status: 'ok', message: `Room power ON for 1 room(s): ${randInt(2, 6)} device(s) OK` },
    ], ts);
  }
  for (let i = 0; i < 30; i++) {
    const room = pick(rooms);
    const ts = T - randInt(1, 6 * 24) * HOUR;
    add(vacant, 'success', { type: 'occupancy_vacant', room_id: room.id, room_name: room.name, org_id: room.org_id }, [
      { ts, step: 'trigger', status: 'ok', message: `${room.name} vacant for 15 min with equipment on` },
      { ts: ts + 300, step: '1. Room power on/off', status: 'ok', message: `Room power OFF for 1 room(s): ${randInt(1, 5)} device(s) OK` },
    ], ts);
  }
  for (let day = 6; day >= 1; day--) {
    const ts = startOfDay(T) - day * DAY + 20 * HOUR;
    add(night, 'success', { type: 'schedule' }, [
      { ts, step: 'trigger', status: 'ok', message: 'Scheduled run (0 20 * * *)' },
      { ts: ts + 2000, step: '1. Room power on/off', status: 'ok', message: `Room power OFF for ${rooms.length} room(s): ${randInt(20, 60)} device(s) OK, ${randInt(0, 3)} skipped/failed` },
      { ts: ts + 2100, step: '2. Send notification', status: 'ok', message: 'Notification sent via in_app' },
    ], ts);
  }
}

function seedMetrics(devices, rooms, T) {
  const step = 10 * MIN;
  const start = T - 24 * HOUR;
  for (const d of devices) {
    const cat = CATEGORIES[d.cat];
    const keys = cat.telemetry.filter((m) => m.chart).map((m) => m.key);
    if (!keys.length) continue;
    const onW = d.drv.power_on_w ?? cat.power.on;
    let battery = 100;
    for (let ts = start; ts <= T; ts += step) {
      const dt = new Date(ts);
      const h = dt.getHours() + dt.getMinutes() / 60;
      const dow = dt.getDay();
      const business = dow >= 1 && dow <= 5 && h >= 8 && h < 18;
      const busy = business && hash01(d.room.id + ':' + Math.floor(ts / HOUR)) < 0.55;
      for (const k of keys) {
        let v;
        switch (k) {
          case 'temperature_c':
            v = d.cat === 'occupancy_sensor' ? 21 + (busy ? 1.4 : 0) + rand(-0.3, 0.3)
              : cat.powerable ? (busy ? 44 : 24) + rand(-2, 2) : ({ camera: 38, dsp: 38, controller: 40, switcher: 41, network_switch: 42, codec: 44, amplifier: 30 }[d.cat] || 35) + (busy ? 4 : 0) + rand(-1.5, 1.5);
            break;
          case 'power_w': v = d.cat === 'lighting' ? (busy ? onW * 0.75 : 1) : busy ? onW * rand(0.93, 1.04) : (d.drv.power_standby_w ?? cat.power.standby); break;
          case 'cpu_pct': v = busy ? rand(25, 60) : rand(3, 12); break;
          case 'memory_pct': v = rand(38, 58); break;
          case 'lamp_pct': v = d.state.lamp_pct; break;
          case 'level_db': v = busy ? rand(-36, -16) : rand(-72, -60); break;
          case 'battery_pct': battery = busy ? Math.max(10, battery - 2.5) : Math.min(100, battery + 4); v = battery; break;
          case 'people_count': v = busy ? randInt(1, Math.max(1, Math.min(d.room.capacity, 14))) : 0; break;
          case 'co2_ppm': v = busy ? rand(650, 1100) : rand(410, 480); break;
          case 'total_power_w': v = busy ? rand(450, 900) : rand(60, 140); break;
          case 'poe_used_w': v = busy ? rand(120, 170) : rand(80, 110); break;
          case 'zoom': v = 1; break;
          default: continue;
        }
        run('INSERT INTO metrics (device_id, ts, key, value) VALUES (?,?,?,?)', d.id, ts, k, round(v, 1));
      }
    }
  }
}

function seedMisc(devices, rooms, drivers, T, userIds) {
  // a few devices start in trouble so the console is lively on first launch
  const pickDev = (cat, n) => devices.filter((d) => d.cat === cat).sort(() => Math.random() - 0.5).slice(0, n);
  for (const d of pickDev('display', 1)) run(`UPDATE devices SET status = 'offline', fault = 'hung', status_since = ? WHERE id = ?`, T - 18 * MIN, d.id);
  for (const d of pickDev('touch_panel', 1)) run(`UPDATE devices SET status = 'offline', fault = 'network', status_since = ? WHERE id = ?`, T - 42 * MIN, d.id);
  for (const d of pickDev('pc', 2)) { d.state.disk_pct = 93.4; run('UPDATE devices SET state = ? WHERE id = ?', d.state, d.id); }
  for (const d of pickDev('projector', 2)) { const life = d.state.lamp_life_h; d.state.lamp_hours = life * 0.93; d.state.lamp_pct = 93; run('UPDATE devices SET state = ? WHERE id = ?', d.state, d.id); }
  for (const d of pickDev('controller', 2)) {
    const cfg = { ...d.config, ssh_enabled: false, ntp: '10.0.0.1' };
    run('UPDATE devices SET config = ? WHERE id = ?', cfg, d.id);
  }
  // config backups
  for (const d of devices.filter((x) => ['controller', 'dsp', 'codec', 'switcher', 'network_switch'].includes(x.cat))) {
    insert('config_backups', { device_id: d.id, config: d.config, note: 'Nightly automatic backup', created_by: 'system', created_at: startOfDay(T) - DAY + 2 * HOUR });
    insert('config_backups', { device_id: d.id, config: d.config, note: 'Commissioning baseline', created_by: 'Alex Morgan', created_at: T - 120 * DAY });
  }
  // firmware jobs
  const drv = drivers.find((d) => d.category === 'microphone' && d.manufacturer === 'Shure');
  insert('firmware_jobs', { org_id: null, driver_id: drv.id, target_version: drv.firmware_versions.at(-2), device_ids: [], status: 'completed', progress: 100,
    log: [{ ts: T - 20 * DAY, level: 'info', msg: 'Rollout finished: 14 succeeded, 0 failed' }], scheduled_at: T - 20 * DAY, started_at: T - 20 * DAY, finished_at: T - 20 * DAY + HOUR, created_by: 'Alex Morgan', created_at: T - 21 * DAY });
  // support sessions
  const olympic = rooms.find((r) => r.name === 'Olympic');
  const sid = insert('support_sessions', { org_id: olympic.org_id, room_id: olympic.id, status: 'waiting', issue: "Laptop won't show on the screen", requester: 'Olympic touch panel', created_at: T - 3 * MIN });
  insert('support_messages', { session_id: sid, sender: 'user', name: 'Room user', body: "I plugged in HDMI but the display says no signal. Meeting starts in 5 min!", created_at: T - 3 * MIN });
  insert('support_messages', { session_id: sid, sender: 'system', name: 'RoomOps', body: 'A technician has been notified. Average response time is under 2 minutes.', created_at: T - 3 * MIN + 2000 });
  for (let i = 0; i < 6; i++) {
    const room = pick(rooms);
    const created = T - randInt(1, 10) * DAY;
    const s = insert('support_sessions', { org_id: room.org_id, room_id: room.id, status: 'closed', issue: pick(['No audio from far end', 'Camera is pointing at the ceiling', 'How do I share wirelessly?', 'Mic is muted and I cannot unmute', 'Projector will not turn on']),
      requester: `${room.name} touch panel`, tech_id: userIds[1], tech_name: 'Sam Rivera', rating: randInt(4, 5), created_at: created, accepted_at: created + randInt(30, 150) * 1000, closed_at: created + randInt(4, 15) * MIN });
    insert('support_messages', { session_id: s, sender: 'tech', name: 'Sam Rivera', body: 'Fixed remotely — you should be all set now.', created_at: created + 4 * MIN });
  }
  // a sample as-built drawing document
  const board = rooms.find((r) => r.name === 'Rainier');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420" font-family="sans-serif"><rect width="640" height="420" fill="#fff"/><text x="20" y="34" font-size="20" font-weight="bold">Rainier Boardroom — AV Rack Elevation (As-Built)</text>${
    ['PDU — APC AP8841', 'Network Switch', 'Control Processor', 'Matrix Switcher', 'Audio DSP', 'Amplifier', 'Room System'].map((n, i) => `<rect x="40" y="${60 + i * 46}" width="300" height="38" fill="#eef2ff" stroke="#334"/><text x="52" y="${84 + i * 46}" font-size="14">${i + 1}U · ${n}</text>`).join('')}<text x="380" y="80" font-size="13">Commissioned by: Diversified</text><text x="380" y="100" font-size="13">Rev C · signed off</text></svg>`;
  const stored = `seed-rainier-rack.svg`;
  fs.writeFileSync(path.join(UPLOAD_DIR, stored), svg);
  insert('documents', { org_id: board.org_id, entity_type: 'room', entity_id: board.id, name: 'Rainier rack elevation (as-built).svg', mime: 'image/svg+xml', size: svg.length, stored_name: stored, kind: 'as-built', uploaded_by: 'Alex Morgan', created_at: T - 100 * DAY });
  // notifications & audit
  insert('notifications', { org_id: null, title: 'Welcome to RoomOps', body: 'Your demo estate is live: 3 customers, ~40 rooms, ~300 devices.', severity: 'info', link: '#/', created_at: T - 30 * MIN });
  const acts = [['user.login', 'user', userIds[0]], ['workflow.update', 'workflow', 1], ['alert_rule.update', 'alert_rule', 2], ['firmware.job_create', 'firmware_job', 1], ['integration.update', 'integration', 1]];
  acts.forEach(([a, e, id], i) => insert('audit_log', { org_id: null, user_id: userIds[0], actor: 'Alex Morgan', action: a, entity_type: e, entity_id: id, details: null, ip: '127.0.0.1', ts: T - (i + 1) * 5 * HOUR }));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  if (process.argv.includes('--force')) closeAndDelete();
  migrate();
  if (!get('SELECT id FROM users LIMIT 1')) seed();
  else console.log('[seed] database already populated (use --force to rebuild)');
  console.log(`[seed] ${all('SELECT COUNT(*) n FROM rooms')[0].n} rooms, ${all('SELECT COUNT(*) n FROM devices')[0].n} devices`);
}
