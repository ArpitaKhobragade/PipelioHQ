import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { initDb, closeDb, driver } from './lib/db.js';
import { seedRoles } from './lib/roles.js';
import { seedAdminFromEnv } from './lib/auth.js';
import { startWorker, stopWorker, recoverInterrupted } from './lib/worker.js';
import { startSyncScheduler } from './lib/sheets.js';
import { PORT } from './lib/config.js';

export async function boot({ port = PORT, worker = true } = {}) {
  await initDb();
  await seedRoles();
  await seedAdminFromEnv();
  const app = createApp();
  const server = await new Promise((resolve) => { const s = app.listen(port, () => resolve(s)); });
  if (worker) {
    await recoverInterrupted();
    startWorker();
    startSyncScheduler();
  }
  return { server, app, port: server.address().port };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  boot().then(({ port }) => {
    console.log(`FounderFinder AI running on http://localhost:${port} (database: ${driver})`);
  }).catch((e) => { console.error('Failed to start:', e); process.exit(1); });
  const bye = async () => { await stopWorker(); await closeDb(); process.exit(0); };
  process.on('SIGINT', bye);
  process.on('SIGTERM', bye);
}

export { closeDb, stopWorker };
