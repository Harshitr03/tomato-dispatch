import { z } from 'zod';

// An unset variable in a .env file arrives as an empty string.
const optionalText = z
  .string()
  .trim()
  .transform((text) => text || undefined)
  .optional();

const schema = z
  .object({
    PORT: z.coerce.number().int().positive().default(3000),
    DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().min(1),
    JWT_SECRET: z.string().min(32),
    PAYMENT_WEBHOOK_SECRET: z.string().min(16),
    DISPATCH_RADIUS_M: z.coerce.number().int().min(100).max(50_000).default(5_000),
    TRUSTED_PROXIES: optionalText,
    EVAL_HOOKS_ENABLED: z.enum(['true', 'false']).default('false'),
    CLOUDFLARE_ACCOUNT_ID: optionalText,
    CLOUDFLARE_API_TOKEN: optionalText,
    WORKERS_AI_MODEL: optionalText,
  })
  .refine((env) => !env.CLOUDFLARE_ACCOUNT_ID === !env.CLOUDFLARE_API_TOKEN, {
    message: 'Set both CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN, or neither',
  });

export function loadConfig() {
  const env = schema.parse(process.env);
  return {
    port: env.PORT,
    databaseUrl: env.DATABASE_URL,
    redisUrl: env.REDIS_URL,
    jwtSecret: env.JWT_SECRET,
    webhookSecret: env.PAYMENT_WEBHOOK_SECRET,
    dispatchRadiusMetres: env.DISPATCH_RADIUS_M,
    trustedProxies: env.TRUSTED_PROXIES,
    evalHooks: env.EVAL_HOOKS_ENABLED === 'true',
    workersAi:
      env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN
        ? {
            accountId: env.CLOUDFLARE_ACCOUNT_ID,
            apiToken: env.CLOUDFLARE_API_TOKEN,
            model: env.WORKERS_AI_MODEL ?? '@cf/openai/gpt-oss-120b',
          }
        : null,
  };
}
