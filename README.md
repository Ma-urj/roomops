# RoomOps — AV & Workspace Technology Operations Platform

RoomOps is a self-hosted platform for managing meeting-room and classroom technology across a whole estate. It monitors and controls AV/UC devices, automates rooms and workflows, tests rooms before meetings, tracks assets and firmware, handles remote support and tickets, and reports on usage, energy and ROI. It also supports managed service providers (MSPs) with multiple customers.

It ships with a **realistic simulated estate**: 3 customer organizations, 4 sites, 42 rooms, 367 devices from 30+ manufacturers, and 60 days of history. Everything works out of the box with no hardware. Real device drivers would replace the simulator (see [Architecture](#architecture)).

> RoomOps is an original implementation. It covers the same kind of capabilities as commercial AV-management suites, but its name, UI and code are not copied from any of them.

---

## Quick start

Requirements: **Node.js 22.13 or newer** (uses the built-in `node:sqlite`; no native modules, no build step).

```bash
npm start
```

Open http://localhost:4300 and sign in with one of the demo accounts below. The password for all of them is `demo1234`.

| Account | Role | Scope |
|---|---|---|
| `admin@roomops.local` | Admin | Service provider: all customers |
| `tech@roomops.local` | Technician | Service provider: all customers |
| `ops@roomops.local` | Manager | Service provider: all customers |
| `manager@northwind.example` | Manager | Northwind Traders only (white-labelled) |
| `viewer@contoso.example` | Viewer | Contoso University only, read-only |
| `tech@fabrikam.example` | Technician | Fabrikam Health only |

Other commands:

```bash
npm run dev     # restart automatically when server files change
npm run reset   # stop the server first, then rebuild the demo database from scratch
```

Environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `4300` | HTTP port |
| `HOST` | `127.0.0.1` | Bind address (`0.0.0.0` to expose on your network for real touch panels) |
| `ROOMOPS_DATA_DIR` | `./data` | SQLite database and uploaded documents |
| `ANTHROPIC_API_KEY` | — | Turns on the Claude-powered Ops Assistant (optional) |
| `ROOMOPS_AI_MODEL` | `claude-opus-5-5` | Model the assistant uses |

---

## Feature tour

### Monitoring & management
- **Live dashboard** you can customize: drag in tiles for readiness, uptime, alerts, MTTR, energy, utilization, site health, meetings at risk, automation activity and device status. You can keep several dashboards per user.
- **Rooms**: grid and list views showing health, readiness score, occupancy, in-call state, device status and next meeting. Each room page has tabs for Overview, Control, Schedule, Readiness, Alerts & tickets, Usage, Documents, Touch panel and Settings.
- **Devices & assets**: a filterable inventory with bulk actions (power, reboot, config backup, maintenance mode). Each device page shows live telemetry with 24-hour charts, remote control, an event log, alerts, configuration and asset lifecycle details.
- **Real-time updates** stream to every screen over Server-Sent Events. Telemetry refreshes every 5 seconds.

### Remote control
- Commands are defined per driver: power, inputs, volume and mute, camera presets, call control, PDU outlets, PoE ports, lighting scenes, shades, PC actions, routing and more. Each command records who ran it.
- **One-click room on/off** handles displays, projectors, codecs, amplifiers, PCs and lighting together.

### Workflow automation & self-healing
- A visual **workflow builder** with 10 trigger types: schedule (cron), alert raised, device status change, meeting start/end with an offset, room vacant, readiness failed, help requested, inbound webhook, and manual.
- **11 action types**: room power, device command, PDU/PoE power-cycle, wait, check device or telemetry, run a readiness test, notify (in-app, email, Teams, Slack, SMS, webhook), create a ticket, resolve an alert, maintenance mode, and HTTP request. Steps can branch on whether the previous check passed or failed.
- Ready-made workflows: **self-heal offline equipment** (cycle power → verify → resolve, or open a ticket), re-register a conferencing system, wake rooms before meetings, power down vacant rooms, after-hours shutdown, help-button escalation, and readiness failure dispatch. A template gallery is included.
- Run history keeps a log for every step.

### Automated room readiness
- End-to-end tests check every device in a room: network reachability, control response, and category-specific checks (video feed, audio path, cloud registration, test call, lamp life, PC agent, and so on).
- **Test profiles** can run on a schedule (cron) and/or a set number of minutes before each booked meeting, scoped by site and room type.
- Includes a pass-rate trend, most frequent failures, and meetings at risk.

### Alerts & service desk
- Alert rules come in several types: offline, telemetry threshold (with a duration), firmware out of date, warranty expiring, configuration drift, and readiness failed. They can resolve automatically, open tickets automatically, and notify on multiple channels.
- **Alerts** can be acknowledged, assigned, resolved, ticketed and handled in bulk. Each alert shows a timeline, the related automation runs, and its recurrence history.
- **Service desk**: tickets in a list or a drag-and-drop board, with SLA timers per priority, internal notes, and **ITSM sync** to ServiceNow, Jira Service Management, Zendesk or Freshservice.

### Remote support
- A **Help** button on the room panel opens a live chat with the technician console. The technician sees the room's live equipment and current meeting, can control devices, run tests and escalate to a ticket.

### Room touch panel
- A customizable control UI for any touch screen, tablet or kiosk browser: start/end meeting, sources, volume and mic mute, camera presets, lighting and shades, custom shortcut buttons, today's schedule, conferencing join/leave, and a Help chat.
- A **panel designer** (theme, accent color, widgets, shortcuts) with a live preview. Each panel uses a private per-room access link that can be rotated.

### Analytics & reporting
- **Space utilization**: booking vs. actual occupancy, no-show rate, a busiest-hours heatmap, results by room type, least-used rooms, and right-sizing.
- **Device usage**: hours in use by category, most and least used devices, fleet uptime, and mix by manufacturer.
- **Performance & service**: uptime, MTTR, MTBF, the share of incidents resolved automatically, truck rolls avoided with the labor saved, SLA compliance, and readiness pass rate.
- **Alerts**: by severity over time, and the top devices, rooms, locations, rules, categories and hours.
- **Energy & sustainability**: kWh, cost, CO₂e, controllable vs. always-on load, the reduction since automation started, projected annual savings, and live waste detection.
- **Assets & lifecycle**: value and book value, age profile, warranty, end-of-life, and a refresh-budget plan.
- An **ROI calculator** prefilled from your own estate.
- CSV export for devices, rooms, alerts, tickets, energy and utilization.

### Insights & AI assistant
- **Predictive failure-risk scoring** based on alert history, service life, warranty, firmware, temperature, lamp life, disk and memory. It includes forecasts (for example, days until lamp end-of-life) and recommended actions.
- **Optimization recommendations** covering underused rooms, no-shows, over-capacity rooms, energy waste, repeat-offender devices, firmware and missing self-healing.
- **Ops Assistant** chat. With `ANTHROPIC_API_KEY` set, it uses Claude through the official Anthropic SDK with read-only tools over live estate data. Without a key, a built-in assistant answers common questions.

### Firmware & configuration
- Firmware compliance per model, plus **staged rollouts** (immediate or scheduled; 3 devices at a time; automatic rollback when verification fails).
- Configuration backups and restore, approved baselines, **drift detection** with a diff, and edit-and-push.

### Estate, integrations & administration
- Organizations → sites → buildings → rooms, plus on-site **edge gateways** that report heartbeat and load.
- A **driver library** of 56 certified drivers across 18 device categories. You can add custom drivers and certify firmware versions.
- **Integrations**: ServiceNow, Jira SM, Zendesk, Freshservice, Slack, Microsoft Teams, email and SMS relays, generic HMAC-signed webhooks, Microsoft 365 and Google calendars, Teams Rooms Pro, Zoom Rooms, Webex, Poly Lens, Logitech Sync, and Entra ID. Each integration can run in demo mode and has a delivery log.
- **Multi-tenant MSP**: a portfolio view, a customer switcher, per-customer white-label branding, and users scoped to a single organization.
- **RBAC** with four roles: viewer, technician, manager and admin. Also users, API keys (bearer tokens), a full **audit log**, and platform settings (branding, energy tariff, CO₂ factor, SLA hours, business hours, labor rates).
- A **REST API** for everything the UI does. The in-app documentation is under Integrations → REST API.

---

## Architecture

```
server/
  index.js            HTTP server, boot sequence
  seed.js             demo estate + 60 days of history
  lib/                db (node:sqlite), http router + SSE, auth/RBAC, util, event bus
  domain/             device category models (telemetry, commands, checks) and driver library
  engine/
    simulator.js      device/gateway simulation: telemetry, meetings, occupancy, faults, commands
    alerts.js         rule evaluation, auto-resolve, notifications, auto-tickets
    workflows.js      trigger matching + step executor with branching
    readiness.js      room readiness test runner
    jobs.js           scheduler: firmware rollouts, readiness schedules, gateway heartbeats
    notify.js         notifications and ITSM/messaging integrations
    insights.js       predictive risk scoring and recommendations
    assistant.js      Ops Assistant (Claude via the official SDK, or built-in)
  routes/             REST API modules
public/
  index.html, js/app.js   single-page console (vanilla ES modules, no build step)
  js/pages/*.js           one module per page
  js/charts.js            dependency-free SVG charts with tooltips
  panel.html, js/panel.js room touch panel
```

- **Zero runtime dependencies.** The only optional package is `@anthropic-ai/sdk`, used by the AI assistant.
- **Storage**: a single SQLite file in WAL mode under `data/`.
- **Real devices**: `engine/simulator.js` implements the same interface a real driver/gateway layer would: `command()`, `roomPower()`, telemetry updates, and status events on the bus. Replacing it with protocol drivers (PJLink, Crestron CIP, Q-SYS QRC, SNMP, xAPI and so on) leaves the alert, workflow, readiness, analytics and UI layers unchanged.
- **Demo-mode integrations** write to the delivery log instead of calling external services. Switch an integration to **Live** and enter real credentials or webhook URLs to send real requests.

## Tuning the simulation

Under **Administration → Platform settings**, the *Simulator fault rate multiplier* controls how often devices fail: `0` means no random faults, `1` is the default (about one fault every 8–10 minutes across the estate), and `3` makes the estate noisy. To see self-healing on demand, open a PDU's Control tab and switch off the outlet that feeds a display. The alert, the self-heal workflow and the recovery all happen live.

## Security notes

- Passwords are hashed with scrypt. Sessions are random tokens stored as SHA-256 hashes in HttpOnly SameSite cookies. API keys are stored hashed.
- Every write endpoint is role-checked, and tenant scoping applies to every query. Users scoped to one organization cannot see other customers.
- Room panels authenticate with a per-room private token and can only run non-destructive commands.
- The demo accounts and `demo1234` password are for local evaluation only. Change or remove them before exposing the server beyond localhost.
