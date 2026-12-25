import { z } from 'zod';
import { ORDER_STATUSES } from '../common/order-status.js';
import { locationSchema, nameSchema, rupeesSchema } from './common.dto.js';

const orderItemSchema = z.object({
  name: nameSchema,
  quantity: z.number().int().min(1).max(20),
  price: rupeesSchema.max(10_000),
});

export const createOrderSchema = z.object({
  restaurant_id: z.uuid(),
  items: z.array(orderItemSchema).min(1).max(50),
  dropoff: locationSchema,
});

export const createOrderHeadersSchema = z.object({
  'idempotency-key': z.string().trim().min(1).max(255),
});

export const orderParamsSchema = z.object({ id: z.uuid() });

export const listOrdersSchema = z.object({
  // A query string gives one value as text and several as an array.
  status: z
    .preprocess((value) => (typeof value === 'string' ? [value] : value), z.array(z.enum(ORDER_STATUSES)).optional())
    .describe('Repeat to match several, such as status=READY&status=PICKED_UP'),
  limit: z.string().trim().min(1).pipe(z.coerce.number()).pipe(z.number().int().min(1).max(100)).default(50),
  cursor: z.uuid().optional().describe('The `next_cursor` of the page before'),
});

export type ListOrdersDto = z.infer<typeof listOrdersSchema>;

export const updateOrderStatusSchema = z.object({ status: z.enum(ORDER_STATUSES) });

export type CreateOrderDto = z.infer<typeof createOrderSchema>;

export const orderResponseSchema = z.object({
  id: z.uuid(),
  status: z.enum(ORDER_STATUSES),
  total: z.number().describe('Rupees'),
  payment_status: z.enum(['PAID', 'UNPAID']),
  customer_id: z.uuid(),
  restaurant_id: z.uuid(),
  rider_id: z.uuid().nullable(),
  items: z.array(z.object({ name: z.string(), quantity: z.number().int(), price: z.number().describe('Rupees') })),
  dropoff: z.object({ lat: z.number(), lng: z.number() }),
  created_at: z.iso.datetime(),
});

export const ordersResponseSchema = z.object({
  orders: z.array(orderResponseSchema),
  next_cursor: z.uuid().nullable().describe('Null on the last page'),
});

export type OrderResponseDto = z.infer<typeof orderResponseSchema>;
export type OrdersResponseDto = z.infer<typeof ordersResponseSchema>;
