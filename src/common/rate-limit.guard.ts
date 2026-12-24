import type { FastifyReply, FastifyRequest } from 'fastify';
import type { RateLimiter } from '../services/rate-limiter.js';
import { currentUser } from './auth.guard.js';
import { AppError } from './errors.js';
import type { RateLimitName } from './rate-limits.js';

export class RateLimitGuard {
  private readonly limiter: RateLimiter;

  constructor(limiter: RateLimiter) {
    this.limiter = limiter;
  }

  /** Must come after AuthGuard, which identifies the user. */
  perUser(name: RateLimitName) {
    return this.check(name, (request) => currentUser(request).id);
  }

  perAddress(name: RateLimitName) {
    return this.check(name, (request) => request.ip);
  }

  private check(name: RateLimitName, callerOf: (request: FastifyRequest) => string) {
    return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
      const waitMs = await this.limiter.take(name, callerOf(request));
      if (waitMs === 0) return;
      const seconds = Math.ceil(waitMs / 1000);
      reply.header('retry-after', seconds);
      throw new AppError(429, 'RATE_LIMITED', `Too many requests, try again in ${seconds}s`);
    };
  }
}
