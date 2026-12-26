import { setTimeout as sleep } from 'node:timers/promises';
import type { SendOptions } from '@vercel/queue';
import { logger, requestContext } from '../common/logger.js';
import { MIN_RECHECK_MS } from '../services/dispatch.service.js';
import type { DispatchJobData, DispatchQueue } from './dispatch.queue.js';

export const DISPATCH_TOPIC = 'dispatch';

const SEND_ATTEMPTS = 3;
const RETRY_AFTER_MS = 200;

export type SendMessage = (topic: string, message: DispatchJobData, options: SendOptions) => Promise<unknown>;

/** For Vercel, which calls api/dispatch.js with each message. Nothing sweeps there, so recoverLost finds orders whose message was lost. */
export class VercelDispatchQueue implements DispatchQueue {
  private readonly send: SendMessage;

  constructor(send: SendMessage) {
    this.send = send;
  }

  async enqueue(orderId: string): Promise<void> {
    await this.sendWithRetries(orderId, { idempotencyKey: `${orderId}:ready` });
  }

  async enqueueAfter(orderId: string, delayMs: number): Promise<void> {
    const delaySeconds = Math.ceil(delayMs / 1000);
    // A redelivered message schedules its own next check. Checks due together share a key, so only one survives.
    const slot = Math.floor((Date.now() + delaySeconds * 1000) / MIN_RECHECK_MS);
    await this.sendWithRetries(orderId, { delaySeconds, idempotencyKey: `${orderId}:${slot}` });
  }

  async close(): Promise<void> {}

  private async sendWithRetries(orderId: string, options: SendOptions): Promise<void> {
    const message = { order_id: orderId, request_id: requestContext.getStore()?.request_id };
    for (let attempt = 1; ; attempt++) {
      try {
        await this.send(DISPATCH_TOPIC, message, options);
        return;
      } catch (error) {
        if (attempt === SEND_ATTEMPTS) throw error;
        logger.warn('[VercelDispatchQueue][sendWithRetries] send failed, trying again', {
          order_id: orderId,
          attempt,
          error,
        });
        await sleep(RETRY_AFTER_MS * attempt);
      }
    }
  }
}
