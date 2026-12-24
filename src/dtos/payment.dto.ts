import { z } from 'zod';
import { rupeesSchema, textSchema } from './common.dto.js';

export const PAYMENT_SUCCEEDED = 'payment.succeeded';

export const paymentEventSchema = z.object({
  id: textSchema(255),
  type: textSchema(120),
});

export const paymentSucceededSchema = paymentEventSchema.extend({
  type: z.literal(PAYMENT_SUCCEEDED),
  data: z.object({ order_id: z.uuid(), amount: rupeesSchema }),
});

export const webhookResponseSchema = z.object({
  received: z.literal(true),
  duplicate: z.boolean(),
});

export type WebhookResponseDto = z.infer<typeof webhookResponseSchema>;
