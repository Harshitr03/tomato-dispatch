import { z } from 'zod';
import { DELAY_REASONS } from '../common/delay.js';
import { ORDER_STATUSES } from '../common/order-status.js';
import { textSchema } from './common.dto.js';

export const askSupportSchema = z.object({
  question: textSchema(500),
  order_id: z.uuid().optional(),
});

export const listDelaysSchema = z.object({
  limit: z.string().trim().min(1).pipe(z.coerce.number<string>()).pipe(z.number().int().min(1).max(500)).default(50),
});

const delaySchema = z.object({
  late: z.boolean(),
  minutes_late: z.number().int(),
  primary_reason: z.enum(DELAY_REASONS).nullable(),
  reasons: z
    .array(z.object({ code: z.enum(DELAY_REASONS), minutes_over: z.number().int() }))
    .describe('Biggest overrun first'),
});

export const supportAnswerSchema = z.object({
  order_id: z.uuid(),
  status: z.enum(ORDER_STATUSES),
  answer: z.string(),
  eta_minutes: z.number().int().nullable().describe('Null once the order is finished, or while it is unpaid'),
  delay: delaySchema,
  source: z.enum(['ai', 'template']),
  tools_used: z.array(z.string()),
});

export const delaysResponseSchema = z.object({
  active_orders: z.number().int(),
  late_orders: z.number().int(),
  by_reason: z.partialRecord(z.enum(DELAY_REASONS), z.number().int()),
  orders: z.array(
    delaySchema.omit({ late: true }).extend({ order_id: z.uuid(), status: z.enum(ORDER_STATUSES) }),
  ),
});

export type AskSupportDto = z.infer<typeof askSupportSchema>;
export type DelayDto = z.infer<typeof delaySchema>;
export type SupportAnswerDto = z.infer<typeof supportAnswerSchema>;
export type DelaysResponseDto = z.infer<typeof delaysResponseSchema>;
