import { z } from 'zod';

export const textSchema = (maxLength: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(maxLength)
    // Postgres text columns cannot store NUL, so it would surface as a 500.
    .refine((text) => !text.includes('\0'), 'Must not contain NUL characters');

export const nameSchema = textSchema(120);

export const rupeesSchema = z.number().min(0).max(20_000_000).multipleOf(0.01);

// Redis GEO rejects anything closer to the poles than this.
export const LATITUDE_LIMIT = 85.05112878;

export const locationSchema = z.object({
  lat: z.number().min(-LATITUDE_LIMIT).max(LATITUDE_LIMIT),
  lng: z.number().min(-180).max(180),
});
