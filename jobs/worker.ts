/**
 * Background worker: `pnpm run worker`, next to the web process.
 *
 * Today the app queues one kind of job, `rules_evaluation`, after a stock
 * change. It turns low stock into notifications. The other job types can be
 * processed, but nothing queues them yet.
 */
import 'dotenv/config';
import { Worker } from 'bullmq';
import { logger } from '@/lib/logger';
import { processJob } from './processJob';
import { QUEUE_NAME } from './queues';

process.env['SERVICE_NAME'] ??= 'worker';
const url = process.env['REDIS_URL'];
if (!url) {
  console.error('REDIS_URL is not set');
  process.exit(1);
}

const worker = new Worker(QUEUE_NAME, (job) => processJob(job.name, job.data), {
  connection: { url, maxRetriesPerRequest: null },
  concurrency: 4,
});
worker.on('ready', () => logger.info('worker ready', { queue: QUEUE_NAME }));
worker.on('completed', (job) => logger.info('job done', { type: job.name, id: job.id }));
worker.on('failed', (job, err) => logger.error('job failed', { type: job?.name, id: job?.id, error: err.message }));
worker.on('error', (err) => logger.error('worker error', { error: err.message }));

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    worker.close().finally(() => process.exit(0));
  });
}
