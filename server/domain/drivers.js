// Built-in device driver library (manufacturer/model definitions). Commands and telemetry are
// derived from the category model, with per-driver options (inputs, outlets, platform...).

const fw = (...versions) => ({ firmware_versions: versions, firmware_latest: versions[versions.length - 1] });

export const DRIVER_LIBRARY = [
  // Displays
  { manufacturer: 'Samsung', model: 'QM85C 85" Display', category: 'display', protocol: 'MDC over TCP', ...fw('1210.4', '1220.1', '1230.2'), power_on_w: 260, power_standby_w: 0.5, options: { inputs: ['HDMI1', 'HDMI2', 'DisplayPort', 'USB-C'] } },
  { manufacturer: 'Samsung', model: 'QB65R 65" Display', category: 'display', protocol: 'MDC over TCP', ...fw('1105.2', '1110.7'), power_on_w: 165, power_standby_w: 0.5, options: { inputs: ['HDMI1', 'HDMI2', 'DisplayPort'] } },
  { manufacturer: 'LG', model: '75UH5N-E 75" Display', category: 'display', protocol: 'LG RS-232/IP', ...fw('3.10.25', '3.11.05', '3.12.10'), power_on_w: 210, power_standby_w: 0.5, options: { inputs: ['HDMI1', 'HDMI2', 'HDMI3', 'DisplayPort'] } },
  { manufacturer: 'Sony', model: 'FW-85BZ40L BRAVIA', category: 'display', protocol: 'Sony Simple IP', ...fw('6.7121', '6.7340'), power_on_w: 280, power_standby_w: 0.5, options: { inputs: ['HDMI1', 'HDMI2', 'HDMI3', 'HDMI4'] } },
  { manufacturer: 'NEC', model: 'MultiSync M651', category: 'display', protocol: 'NEC External Control', ...fw('R1.302', 'R1.405'), power_on_w: 150, power_standby_w: 0.4, options: { inputs: ['HDMI1', 'HDMI2', 'DisplayPort', 'OPS'] } },
  { manufacturer: 'Microsoft', model: 'Surface Hub 3 50"', category: 'display', protocol: 'Microsoft Graph / Intune', ...fw('22H2.3', '23H2.1'), power_on_w: 180, power_standby_w: 2, options: { inputs: ['Internal', 'HDMI1', 'USB-C'] } },
  // Projectors
  { manufacturer: 'Epson', model: 'EB-PU2010B Laser', category: 'projector', protocol: 'ESC/VP.net', ...fw('1.03', '1.07'), power_on_w: 420, power_standby_w: 0.5, rated_life_h: 20000, options: { inputs: ['HDMI1', 'HDMI2', 'HDBaseT', 'SDI'] } },
  { manufacturer: 'Panasonic', model: 'PT-MZ880 Laser', category: 'projector', protocol: 'PJLink Class 2', ...fw('2.00', '2.14', '2.21'), power_on_w: 380, power_standby_w: 0.4, rated_life_h: 20000, options: { inputs: ['HDMI1', 'HDMI2', 'DIGITAL LINK'] } },
  { manufacturer: 'NEC', model: 'NP-ME403U Lamp', category: 'projector', protocol: 'PJLink Class 1', ...fw('1.2.0', '1.3.1'), power_on_w: 310, power_standby_w: 0.3, rated_life_h: 5000, options: { inputs: ['HDMI1', 'HDMI2', 'VGA'] } },
  { manufacturer: 'Barco', model: 'G62-W9', category: 'projector', protocol: 'Barco Projector Protocol', ...fw('1.8.5', '1.9.2'), power_on_w: 450, power_standby_w: 0.5, rated_life_h: 20000, options: { inputs: ['HDMI', 'HDBaseT', 'DisplayPort'] } },
  // Cameras
  { manufacturer: 'Logitech', model: 'Rally Camera', category: 'camera', protocol: 'Logitech Sync', ...fw('1.4.20', '1.5.12'), power_on_w: 13 },
  { manufacturer: 'Poly', model: 'EagleEye IV', category: 'camera', protocol: 'Poly Lens API', ...fw('4.1.0', '4.2.3'), power_on_w: 14 },
  { manufacturer: 'Sony', model: 'SRG-X400 PTZ', category: 'camera', protocol: 'VISCA over IP', ...fw('2.10', '2.20'), power_on_w: 18 },
  { manufacturer: 'Huddly', model: 'L1 AI Camera', category: 'camera', protocol: 'Huddly API', ...fw('1.6.8', '1.7.4'), power_on_w: 12 },
  { manufacturer: 'AVer', model: 'PTC310UV2', category: 'camera', protocol: 'AVer IP Control', ...fw('0.0.0000.24', '0.0.0000.31'), power_on_w: 16 },
  // Microphones
  { manufacturer: 'Shure', model: 'MXA920 Ceiling Array', category: 'microphone', protocol: 'Shure Command Strings', ...fw('5.3.18', '5.5.27', '6.0.30'), power_on_w: 9 },
  { manufacturer: 'Shure', model: 'ULX-D Wireless Handheld', category: 'microphone', protocol: 'Shure Command Strings', ...fw('2.6.10', '2.7.1'), power_on_w: 5, options: { wireless: true } },
  { manufacturer: 'Sennheiser', model: 'TeamConnect Ceiling 2', category: 'microphone', protocol: 'Sennheiser SSC', ...fw('1.8.0', '1.9.3'), power_on_w: 8 },
  { manufacturer: 'Sennheiser', model: 'SpeechLine Digital Wireless', category: 'microphone', protocol: 'Sennheiser SSC', ...fw('3.2.4', '3.4.0'), power_on_w: 4, options: { wireless: true } },
  { manufacturer: 'Audio-Technica', model: 'ATND1061 Beamforming', category: 'microphone', protocol: 'AT Control Protocol', ...fw('1.2.3', '1.3.0'), power_on_w: 7 },
  // DSPs
  { manufacturer: 'Biamp', model: 'Tesira FORTÉ X 1600', category: 'dsp', protocol: 'Tesira Text Protocol', ...fw('4.6.0', '4.8.1', '4.9.0'), power_on_w: 48 },
  { manufacturer: 'QSC', model: 'Q-SYS Core Nano', category: 'dsp', protocol: 'Q-SYS QRC', ...fw('9.10.0', '9.12.1'), power_on_w: 35 },
  { manufacturer: 'Shure', model: 'IntelliMix P300', category: 'dsp', protocol: 'Shure Command Strings', ...fw('4.4.10', '4.6.2'), power_on_w: 12 },
  // Codecs / UC
  { manufacturer: 'Cisco', model: 'Room Bar Pro', category: 'codec', protocol: 'xAPI over HTTPS', ...fw('RoomOS 11.14', 'RoomOS 11.17', 'RoomOS 11.20'), power_on_w: 75, power_standby_w: 14, options: { platform: 'Webex', app_version: 'RoomOS 11.20' } },
  { manufacturer: 'Poly', model: 'Studio X70', category: 'codec', protocol: 'Poly Lens API', ...fw('4.1.1', '4.2.0', '4.3.0'), power_on_w: 70, power_standby_w: 12, options: { platform: 'Zoom Rooms', app_version: '6.2.5' } },
  { manufacturer: 'Logitech', model: 'RoomMate + Tap IP', category: 'codec', protocol: 'Logitech Sync', ...fw('1.11.3', '1.12.7'), power_on_w: 45, power_standby_w: 10, options: { platform: 'Microsoft Teams', app_version: '5.4.12' } },
  { manufacturer: 'Yealink', model: 'MVC860 Teams Rooms', category: 'codec', protocol: 'Yealink Device Management', ...fw('122.15.0.18', '122.15.0.27'), power_on_w: 60, power_standby_w: 11, options: { platform: 'Microsoft Teams', app_version: '5.3.25' } },
  { manufacturer: 'Neat', model: 'Bar Pro', category: 'codec', protocol: 'Neat Pulse API', ...fw('NFA1.20240905', 'NFA1.20241128'), power_on_w: 50, power_standby_w: 9, options: { platform: 'Zoom Rooms', app_version: '6.3.0' } },
  // Controllers & panels
  { manufacturer: 'Crestron', model: 'CP4N Control System', category: 'controller', protocol: 'CIP / SSH', ...fw('2.8001.00034', '2.8002.00012'), power_on_w: 18 },
  { manufacturer: 'Extron', model: 'IPCP Pro 555Q xi', category: 'controller', protocol: 'Extron SIS', ...fw('3.12.0001', '3.14.0002'), power_on_w: 15 },
  { manufacturer: 'AMX', model: 'NX-2200 NetLinx', category: 'controller', protocol: 'ICSP', ...fw('1.6.179', '1.6.201'), power_on_w: 14 },
  { manufacturer: 'Crestron', model: 'TSW-1070 Touch Screen', category: 'touch_panel', protocol: 'CIP', ...fw('3.002.1061', '3.003.0022'), power_on_w: 9 },
  { manufacturer: 'Extron', model: 'TLP Pro 1025T', category: 'touch_panel', protocol: 'Extron SIS', ...fw('1.11', '1.14'), power_on_w: 8 },
  { manufacturer: 'Logitech', model: 'Tap Scheduler', category: 'touch_panel', protocol: 'Logitech Sync', ...fw('1.8.0', '1.9.4'), power_on_w: 7 },
  // Switching
  { manufacturer: 'Extron', model: 'DTP CrossPoint 84 4K', category: 'switcher', protocol: 'Extron SIS', ...fw('1.06', '1.09'), power_on_w: 65 },
  { manufacturer: 'Crestron', model: 'DM-MD8X8-CPU3', category: 'switcher', protocol: 'CIP', ...fw('1.3922.00008', '1.4000.00003'), power_on_w: 80 },
  { manufacturer: 'Kramer', model: 'VS-88UHD', category: 'switcher', protocol: 'Protocol 3000', ...fw('2.3', '2.6'), power_on_w: 55 },
  // Power
  { manufacturer: 'APC', model: 'AP8841 Switched Rack PDU', category: 'pdu', protocol: 'SNMP v3', ...fw('6.9.6', '7.0.6', '7.1.2'), power_on_w: 5, options: { outlets: 8 } },
  { manufacturer: 'Panamax', model: 'BlueBOLT M4320-PRO', category: 'pdu', protocol: 'BlueBOLT API', ...fw('2.5.1', '2.6.0'), power_on_w: 4, options: { outlets: 8 } },
  { manufacturer: 'WattBox', model: 'WB-800-IPVM-12', category: 'pdu', protocol: 'WattBox Integration Protocol', ...fw('2.4.0.3', '2.6.0.1'), power_on_w: 4, options: { outlets: 12 } },
  // Computers & USB
  { manufacturer: 'Dell', model: 'OptiPlex 7020 Micro', category: 'pc', protocol: 'RoomOps Agent', ...fw('1.18.0', '1.21.1'), power_on_w: 45, power_standby_w: 2 },
  { manufacturer: 'Lenovo', model: 'ThinkSmart Core', category: 'pc', protocol: 'RoomOps Agent', ...fw('M3B.22', 'M3B.27'), power_on_w: 55, power_standby_w: 2 },
  { manufacturer: 'HP', model: 'Elite Mini 800 G9', category: 'pc', protocol: 'RoomOps Agent', ...fw('02.17.00', '02.21.00'), power_on_w: 50, power_standby_w: 2 },
  { manufacturer: 'Jabra', model: 'Speak2 75 Speakerphone', category: 'usb', protocol: 'USB via Agent', ...fw('1.21.0', '1.23.0'), power_on_w: 2, options: { usb_type: 'Speakerphone' } },
  { manufacturer: 'Logitech', model: 'MeetUp 2 USB Camera', category: 'usb', protocol: 'USB via Agent', ...fw('1.0.244', '1.0.272'), power_on_w: 6, options: { usb_type: 'Camera' } },
  { manufacturer: 'IPEVO', model: 'VZ-X Document Camera', category: 'usb', protocol: 'USB via Agent', ...fw('1.1', '1.3'), power_on_w: 3, options: { usb_type: 'Document camera' } },
  // Network
  { manufacturer: 'Netgear', model: 'M4250-26G4F-PoE+ AV Line', category: 'network_switch', protocol: 'SNMP / REST', ...fw('13.0.4.21', '13.0.4.26'), power_on_w: 45 },
  { manufacturer: 'Cisco', model: 'Catalyst 9200CX-12P', category: 'network_switch', protocol: 'SNMP / NETCONF', ...fw('17.9.4', '17.12.2'), power_on_w: 38 },
  // Environment
  { manufacturer: 'Lutron', model: 'Quantum Vue Zone', category: 'lighting', protocol: 'Lutron Integration Protocol', ...fw('3.2.0', '3.4.1'), power_on_w: 240, power_standby_w: 1 },
  { manufacturer: 'Lutron', model: 'Sivoia QS Shades', category: 'shades', protocol: 'Lutron Integration Protocol', ...fw('3.2.0', '3.4.1'), power_on_w: 2 },
  { manufacturer: 'Crestron', model: 'GLS-ODT-C-CN Sensor', category: 'occupancy_sensor', protocol: 'Cresnet', ...fw('1.0.12', '1.1.4'), power_on_w: 2 },
  { manufacturer: 'Butlr', model: 'Heatic 2+ People Counter', category: 'occupancy_sensor', protocol: 'Butlr Cloud API', ...fw('2.3.1', '2.5.0'), power_on_w: 1 },
  // Audio amplification & sharing
  { manufacturer: 'QSC', model: 'SPA4-100 Amplifier', category: 'amplifier', protocol: 'Q-SYS QRC', ...fw('9.10.0', '9.12.1'), power_on_w: 160, power_standby_w: 3 },
  { manufacturer: 'Crown', model: 'DCi 4|600N', category: 'amplifier', protocol: 'HiQnet', ...fw('2.1.4', '2.2.0'), power_on_w: 210, power_standby_w: 4 },
  { manufacturer: 'Barco', model: 'ClickShare CX-50 Gen 2', category: 'wireless_presentation', protocol: 'ClickShare REST API', ...fw('2.18.0', '2.20.1', '2.21.0'), power_on_w: 14 },
  { manufacturer: 'Mersive', model: 'Solstice Pod Gen3', category: 'wireless_presentation', protocol: 'Solstice OpenControl', ...fw('6.1.2', '6.2.3'), power_on_w: 11 },
];

export const PROTOCOL_DESCRIPTIONS = {
  'PJLink Class 1': 'Industry-standard projector control over TCP 4352.',
  'SNMP v3': 'Authenticated, encrypted SNMP polling and set operations.',
};
