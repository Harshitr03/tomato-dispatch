import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { type AuthGuard, currentUser } from '../common/auth.guard.js';
import type { RateLimitGuard } from '../common/rate-limit.guard.js';
import { locationSchema } from '../dtos/common.dto.js';
import { nearbyRidersSchema, riderParamsSchema } from '../dtos/rider.dto.js';
import type { RiderService } from '../services/rider.service.js';

export class RiderController {
  private readonly riderService: RiderService;
  private readonly guard: AuthGuard;
  private readonly rateLimit: RateLimitGuard;

  constructor(riderService: RiderService, guard: AuthGuard, rateLimit: RateLimitGuard) {
    this.riderService = riderService;
    this.guard = guard;
    this.rateLimit = rateLimit;
  }

  registerRoutes(app: FastifyInstance): void {
    app.post(
      '/api/riders/:id/location',
      { onRequest: [this.guard.allow('rider'), this.rateLimit.perUser('rider_location')] },
      (request, reply) => this.recordPing(request, reply),
    );
    app.get('/api/riders/nearby', { onRequest: this.guard.allow('admin') }, (request, reply) =>
      this.listNearby(request, reply),
    );
  }

  private async recordPing(request: FastifyRequest, reply: FastifyReply) {
    const { id } = riderParamsSchema.parse(request.params);
    const location = locationSchema.parse(request.body);
    return reply.send(await this.riderService.recordPing(currentUser(request), id, location));
  }

  private async listNearby(request: FastifyRequest, reply: FastifyReply) {
    return reply.send(await this.riderService.listNearby(nearbyRidersSchema.parse(request.query)));
  }
}
