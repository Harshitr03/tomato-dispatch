import { z } from 'zod';
import { ORDER_STATUSES } from '../common/order-status.js';

export const trackingMessageSchema = z.object({
  type: z.enum(['snapshot', 'status', 'location']),
  order_id: z.uuid(),
  status: z.enum(ORDER_STATUSES),
  rider: z
    .object({ id: z.uuid(), lat: z.number().nullable(), lng: z.number().nullable() })
    .nullable()
    .describe('Set while a rider is assigned. lat and lng are null if the rider has gone silent.'),
  eta_seconds: z.number().int().nullable(),
  at: z.iso.datetime(),
});

export type TrackingMessageDto = z.infer<typeof trackingMessageSchema>;
