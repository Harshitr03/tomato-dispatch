import { z } from 'zod';
import { ROLES } from '../common/roles.js';
import { locationSchema, nameSchema } from './common.dto.js';

const credentials = {
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  password: z.string().min(8).max(128),
};

export const registerSchema = z.discriminatedUnion('role', [
  z.object({ role: z.literal('customer'), ...credentials }),
  z.object({ role: z.literal('rider'), ...credentials }),
  z.object({
    role: z.literal('restaurant'),
    ...credentials,
    name: nameSchema,
    location: locationSchema,
  }),
]);

export const loginSchema = z.object({
  email: credentials.email,
  password: z.string().min(1).max(128),
});

export type RegisterDto = z.infer<typeof registerSchema>;
export type LoginDto = z.infer<typeof loginSchema>;

export const authResponseSchema = z.object({
  id: z.uuid(),
  role: z.enum(ROLES),
  token: z.string(),
});

export type AuthResponseDto = z.infer<typeof authResponseSchema>;
