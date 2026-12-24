import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { requestContext } from '../common/logger.js';
import type { DispatchJobData, DispatchQueue } from './dispatch.queue.js';

export const DISPATCH_QUEUE = 'dispatch';

// A finished job must disappear, because BullMQ ignores a new job that reuses its id.
const JOB_OPTIONS = { removeOnComplete: true, removeOnFail: true };

/** For an always-on server, where DispatchWorker takes the jobs and sweeps for lost ones. */
export class BullDispatchQueue implements DispatchQueue {
  private readonly queue: Queue<DispatchJobData>;

  constructor(redis: Redis) {
    this.queue = new Queue(DISPATCH_QUEUE, { connection: redis });
  }

  /** Does nothing if the order is already queued. */
  async enqueue(orderId: string): Promise<void> {
    await this.queue.add('dispatch', this.data(orderId), { ...JOB_OPTIONS, jobId: `order-${orderId}` });
  }

  async enqueueAfter(orderId: string, delayMs: number): Promise<void> {
    await this.queue.add('dispatch', this.data(orderId), { ...JOB_OPTIONS, delay: delayMs });
  }

  async startSweeping(everyMs: number): Promise<void> {
    await this.queue.upsertJobScheduler('sweep', { every: everyMs }, { name: 'sweep', opts: JOB_OPTIONS });
  }

  async close(): Promise<void> {
    await this.queue.close();
  }

  private data(orderId: string): DispatchJobData {
    return { order_id: orderId, request_id: requestContext.getStore()?.request_id };
  }
}
