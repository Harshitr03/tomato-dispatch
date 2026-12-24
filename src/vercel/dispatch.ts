import { randomUUID } from 'node:crypto';
import { handleCallback } from '@vercel/queue';
import { logger, requestContext } from '../common/logger.js';
import type { DispatchJobData } from '../queues/dispatch.queue.js';
import { services } from './runtime.js';

const LONGEST_RETRY_SECONDS = 300;

export const POST = handleCallback<DispatchJobData>(
  ({ order_id, request_id }, { deliveryCount }) =>
    requestContext.run({ request_id: request_id ?? randomUUID() }, async () => {
      const startedAt = performance.now();
      if (order_id) await services.dispatchService.dispatchOrder(order_id);
      logger.info('[VercelDispatch][POST] message handled', {
        order_id,
        delivery_count: deliveryCount,
        duration_ms: Math.round(performance.now() - startedAt),
      });
    }),
  {
    retry: (error, { messageId, deliveryCount }) => {
      logger.error('[VercelDispatch][retry] message failed', {
        message_id: messageId,
        delivery_count: deliveryCount,
        error,
      });
      return { afterSeconds: Math.min(LONGEST_RETRY_SECONDS, 2 ** deliveryCount) };
    },
  },
);
