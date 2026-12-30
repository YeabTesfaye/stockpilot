import { Queue } from 'bullmq';
import { logger } from '@/lib/logger';

export const QUEUE_NAME = 'stockpilot';

/** What each job needs. Every job names the one tenant that it works for. */
export type JobPayloads = {
  rules_evaluation: { tenantId: string; userId: string; userName: string };
  purchase_recommendation: { tenantId: string };
  reorder_point_refresh: { tenantId: string };
  forecast_refresh: { tenantId: string; materialIds: string[] };
};
export type JobType = keyof JobPayloads;

let queue: Queue | undefined;

function getQueue(): Queue | null {
  const url = process.env['REDIS_URL'];
  if (!url) return null;
  if (!queue) {
    queue = new Queue(QUEUE_NAME, {
      connection: { url, maxRetriesPerRequest: 1, connectTimeout: 2000 },
      defaultJobOptions: { attempts: 3, backoff: { type: 'exponential', delay: 1000 }, removeOnComplete: 100, removeOnFail: 100 },
    });
    queue.on('error', (err) => logger.warn('queue connection problem', { error: err.message }));
  }
  return queue;
}

/**
 * Adds a background job. Redis is optional for the web app: without it, stock
 * changes still work and only the background step is skipped. Returns whether
 * the job was queued.
 */
export async function enqueueJob<T extends JobType>(type: T, payload: JobPayloads[T]): Promise<boolean> {
  const q = getQueue();
  if (!q) return false;
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Redis did not answer in time')), 3000);
    });
    await Promise.race([q.add(type, payload), timeout]);
    return true;
  } catch (err) {
    logger.warn('job not queued', { type, error: err instanceof Error ? err.message : String(err) });
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function closeQueue(): Promise<void> {
  await queue?.close();
  queue = undefined;
}
