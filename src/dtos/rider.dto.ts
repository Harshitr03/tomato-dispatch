import { z } from 'zod';
import { LATITUDE_LIMIT } from './common.dto.js';

export const riderParamsSchema = z.object({ id: z.uuid() });

export const offerParamsSchema = z.object({ id: z.uuid(), offerId: z.uuid() });

// Coercing '' directly would silently turn a blank value into 0.
const queryNumber = z.string().trim().min(1).pipe(z.coerce.number());

export const nearbyRidersSchema = z.object({
  lat: queryNumber.pipe(z.number().min(-LATITUDE_LIMIT).max(LATITUDE_LIMIT)),
  lng: queryNumber.pipe(z.number().min(-180).max(180)),
  radius_m: queryNumber.pipe(z.number().min(1).max(50_000)).default(5_000),
  limit: queryNumber.pipe(z.number().int().min(1).max(100)).default(10),
});

export type NearbyRidersDto = z.infer<typeof nearbyRidersSchema>;

export const riderPingResponseSchema = z.object({
  rider_id: z.uuid(),
  online: z.literal(true),
});

export const riderOffersResponseSchema = z.object({
  offers: z.array(z.object({ offer_id: z.uuid(), order_id: z.uuid() })),
});

export const nearbyRidersResponseSchema = z.object({
  riders: z.array(
    z.object({ rider_id: z.uuid(), distance_m: z.number(), lat: z.number(), lng: z.number() }),
  ),
});

export type RiderPingResponseDto = z.infer<typeof riderPingResponseSchema>;
export type RiderOffersResponseDto = z.infer<typeof riderOffersResponseSchema>;
export type NearbyRidersResponseDto = z.infer<typeof nearbyRidersResponseSchema>;
