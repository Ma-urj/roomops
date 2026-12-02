// RoomOps server entry point.
import http from 'node:http';
import { createHandler } from './lib/http.js';
import { authenticate, scopeFor } from './lib/auth.js';
import { get } from './lib/db.js';
import { seedIfEmpty } from './seed.js';
import { sim } from './engine/simulator.js';
import { alertEngine } from './engine/alerts.js';
import { workflowEngine } from './engine/workflows.js';
import { startJobs } from './engine/jobs.js';
import { runScope } from './engine/readiness.js';
import { aiConfigured } from './engine/assistant.js';

import './routes/admin.js';
import './routes/estate.js';
import './routes/devices.js';
import './routes/ops.js';
import './routes/automation.js';
import './routes/analytics.js';
import './routes/assistant.js';

const PORT = Number(process.env.PORT || 4300);
const HOST = process.env.HOST || '127.0.0.1';

seedIfEmpty();
sim.load();
alertEngine.start();
workflowEngine.start(alertEngine);
startJobs();
sim.start();

// first boot: give every room an initial readiness result
if (!get('SELECT id FROM readiness_results WHERE trigger != ? LIMIT 1', 'scheduled') || !get('SELECT id FROM rooms WHERE readiness_status IS NOT NULL LIMIT 1')) {
  setTimeout(() => runScope({}, { trigger: 'startup' }), 1500);
}

const handler = createHandler({
  authenticate,
  scopeFor,
  onError: (err, ctx) => console.error(`[http] ${ctx.method} ${ctx.path}:`, err),
});

const server = http.createServer(handler);
server.keepAliveTimeout = 65_000;
server.listen(PORT, HOST, () => {
  console.log(`\n  RoomOps is running → http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  console.log(`  Demo login: admin@roomops.local / demo1234   (see README for other roles)`);
  console.log(`  Ops Assistant: ${aiConfigured() ? 'Claude (ANTHROPIC credentials found)' : 'built-in mode (set ANTHROPIC_API_KEY for Claude)'}\n`);
});

const shutdown = () => {
  console.log('Shutting down…');
  sim.stop();
  try { sim.flushDaily(Date.now()); } catch { /* ignore */ }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
