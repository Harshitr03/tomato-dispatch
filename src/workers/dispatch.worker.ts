import { randomUUID } from 'node:crypto';
import { type Job, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { logger, requestContext } from '../common/logger.js';
import { BullDispatchQueue, DISPATCH_QUEUE } from '../queues/bull-dispatch.queue.js';
import type { DispatchJobData } from '../queues/dispatch.queue.js';
import type { DispatchService } from '../services/dispatch.service.js';

const CONCURRENCY = 10;

export interface DispatchWorkerOptions {
  service: DispatchService;
  redisUrl: string;
  sweepEveryMs: number;
  rescheduleEveryMs: number;
}

export interface DispatchWorker {
  close(): Promise<void>;
}

export async function startDispatchWorker(options: DispatchWorkerOptions): Promise<DispatchWorker> {
  const { service, redisUrl, sweepEveryMs, rescheduleEveryMs } = options;

  const handle = async (job: Job<DispatchJobData>): Promise<void> => {
    if (job.name === 'sweep') return service.sweep();
    if (job.data.order_id) return service.dispatchOrder(job.data.order_id);
  };

  // BullMQ blocks on this connection while waiting for jobs, so it needs its own, with no retry limit.
  const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const worker = new Worker<DispatchJobData>(
    DISPATCH_QUEUE,
    (job) => requestContext.run({ request_id: job.data.request_id ?? randomUUID() }, () => handle(job)),
    { connection, concurrency: CONCURRENCY },
  );
  worker.on('failed', (job, error) => {
    logger.error('[DispatchWorker][onFailed] job failed', {
      job: job?.name,
      order_id: job?.data.order_id,
      request_id: job?.data.request_id,
      error,
    });
  });
  worker.on('error', (error) => {
    logger.error('[DispatchWorker][onError] worker error', { error });
  });
  const queue = new BullDispatchQueue(connection);
  await queue.startSweeping(sweepEveryMs);
  // The schedule lives in Redis, so it is gone if Redis restarts without its data.
  const reschedule = setInterval(() => {
    queue.startSweeping(sweepEveryMs).catch((error: unknown) => {
      logger.error('[DispatchWorker][reschedule] could not schedule sweeps', { error });
    });
  }, rescheduleEveryMs);

  return {
    async close() {
      clearInterval(reschedule);
      await worker.close();
      await queue.close();
      await connection.quit();
    },
  };
}
