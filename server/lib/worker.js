import { query } from './db.js';
import { loadSettings } from './settings.js';
import { processCompany } from './pipeline.js';
import { sleep } from './util.js';

let running = 0;
let stopped = false;
const active = new Set();

export async function recoverInterrupted() {
  // companies left in "processing" by a crash/restart go back to the queue — partial people already saved are kept
  await query(`UPDATE companies SET status='queued', stage=NULL WHERE status='processing'`);
}

async function tick() {
  const cfg = await loadSettings();
  const free = Math.max(1, cfg.concurrency) - running;
  if (free <= 0) return;
  const rows = await query(
    `UPDATE companies SET status='processing', stage='starting' WHERE id IN (SELECT id FROM companies WHERE status='queued' ORDER BY id LIMIT $1) RETURNING id`,
    [free]
  );
  for (const { id } of rows) {
    running++;
    active.add(id);
    processCompany(id)
      .catch(async (e) => {
        console.error(`[worker] company ${id} crashed:`, e);
        await query(`UPDATE companies SET status='failed', error=$2, stage='done', finished_at=now() WHERE id=$1`, [id, `Unexpected error: ${e.message}`]).catch(() => {});
      })
      .finally(() => { running--; active.delete(id); });
  }
}

export function startWorker() {
  (async () => {
    while (!stopped) {
      try { await tick(); } catch (e) { console.error('[worker] tick error', e.message); }
      await sleep(1000);
    }
  })();
}
export async function stopWorker() {
  stopped = true;
  for (let i = 0; i < 100 && running > 0; i++) await sleep(100);
}
export const workerState = () => ({ running, active: [...active] });
