import { z } from 'zod';
import { locationSchema } from './common.dto.js';

const actorCount = z.number().int().min(0).max(1_000).default(0);

export const createActorsSchema = z.object({
  riders: actorCount,
  restaurants: actorCount,
  customers: actorCount,
  near: locationSchema,
  rider_capacity: z.number().int().min(1).max(100).default(2),
});

export type CreateActorsDto = z.infer<typeof createActorsSchema>;

const actorSchema = z.object({ id: z.uuid(), token: z.string() });

export const payOrderSchema = z.object({ order_id: z.uuid() });

export const playKitchenSchema = z.object({ order_id: z.uuid() });

export const createActorsResponseSchema = z.object({
  riders: z.array(actorSchema.extend({ capacity: z.number().int() })),
  restaurants: z.array(actorSchema),
  customers: z.array(actorSchema),
});

export type CreateActorsResponseDto = z.infer<typeof createActorsResponseSchema>;
