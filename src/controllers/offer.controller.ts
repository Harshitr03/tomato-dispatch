import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { type AuthGuard, currentUser } from '../common/auth.guard.js';
import { offerParamsSchema, riderParamsSchema } from '../dtos/rider.dto.js';
import type { OfferService } from '../services/offer.service.js';

export class OfferController {
  private readonly offerService: OfferService;
  private readonly guard: AuthGuard;

  constructor(offerService: OfferService, guard: AuthGuard) {
    this.offerService = offerService;
    this.guard = guard;
  }

  registerRoutes(app: FastifyInstance): void {
    const riderOnly = { onRequest: this.guard.allow('rider') };
    app.get('/api/riders/:id/offers', riderOnly, (request, reply) => this.listOffers(request, reply));
    app.post('/api/riders/:id/offers/:offerId/accept', riderOnly, (request, reply) =>
      this.acceptOffer(request, reply),
    );
  }

  private async listOffers(request: FastifyRequest, reply: FastifyReply) {
    const { id } = riderParamsSchema.parse(request.params);
    return reply.send(await this.offerService.listOffers(currentUser(request), id));
  }

  private async acceptOffer(request: FastifyRequest, reply: FastifyReply) {
    const { id, offerId } = offerParamsSchema.parse(request.params);
    return reply.send(await this.offerService.acceptOffer(currentUser(request), id, offerId));
  }
}
