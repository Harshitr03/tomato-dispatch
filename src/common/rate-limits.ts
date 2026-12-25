export interface RateLimit {
  /** How many requests can arrive at once. */
  burst: number;
  /** How fast used requests come back. */
  perMinute: number;
  /** Count in each server's memory instead of in Redis. */
  perServer?: boolean;
}

export const RATE_LIMITS = {
  register: { burst: 30, perMinute: 30 },
  login: { burst: 20, perMinute: 20 },
  // Generous because phones on one mobile network can share an address.
  browse: { burst: 120, perMinute: 240, perServer: true },
  // Generous because the launch load test may send all 300 of its orders as one customer.
  create_order: { burst: 300, perMinute: 150 },
  // Checking this in Redis would cost more commands than saving the ping it protects Redis from.
  rider_location: { burst: 20, perMinute: 120, perServer: true },
  support_ask: { burst: 10, perMinute: 10 },
  // Protects the shared daily Workers AI quota. Over it, support answers come from the template.
  support_ai: { burst: 20, perMinute: 20 / (24 * 60) },
} satisfies Record<string, RateLimit>;

export type RateLimitName = keyof typeof RATE_LIMITS;
export type RateLimits = Record<RateLimitName, RateLimit>;
