import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { type AuthGuard, currentUser } from '../common/auth.guard.js';
import { ROLES } from '../common/roles.js';
import { orderParamsSchema } from '../dtos/order.dto.js';
import type { TrackingService } from '../services/tracking.service.js';

export class TrackingController {
  private readonly trackingService: TrackingService;
  private readonly guard: AuthGuard;

  constructor(trackingService: TrackingService, guard: AuthGuard) {
    this.trackingService = trackingService;
    this.guard = guard;
  }

  registerRoutes(app: FastifyInstance): void {
    app.get(
      '/api/orders/:id/track',
      { onRequest: this.guard.allowWithQueryToken(...ROLES) },
      (request, reply) => this.track(request, reply),
    );
    // Open streams never finish on their own, so a graceful shutdown would wait for them forever.
    app.addHook('preClose', async () => this.trackingService.closeAll());
  }

  private async track(request: FastifyRequest, reply: FastifyReply) {
    const { id } = orderParamsSchema.parse(request.params);
    const stream = await this.trackingService.track(currentUser(request), id);

    // The viewer may already have left while the snapshot was loading.
    if (reply.raw.destroyed) stream.destroy();
    else reply.raw.once('close', () => stream.destroy());

    return reply
      .header('content-type', 'text/event-stream; charset=utf-8')
      .header('cache-control', 'no-cache, no-transform')
      .header('x-accel-buffering', 'no')
      .send(stream);
  }
}
