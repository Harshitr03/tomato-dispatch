import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { type AuthGuard, currentUser } from '../common/auth.guard.js';
import type { RateLimitGuard } from '../common/rate-limit.guard.js';
import { ROLES } from '../common/roles.js';
import { askSupportSchema, listDelaysSchema } from '../dtos/support.dto.js';
import type { SupportService } from '../services/support.service.js';

export class SupportController {
  private readonly supportService: SupportService;
  private readonly guard: AuthGuard;
  private readonly rateLimit: RateLimitGuard;

  constructor(supportService: SupportService, guard: AuthGuard, rateLimit: RateLimitGuard) {
    this.supportService = supportService;
    this.guard = guard;
    this.rateLimit = rateLimit;
  }

  registerRoutes(app: FastifyInstance): void {
    app.post(
      '/api/support/ask',
      { onRequest: [this.guard.allow(...ROLES), this.rateLimit.perUser('support_ask')] },
      (request, reply) => this.ask(request, reply),
    );
    app.get('/api/support/delays', { onRequest: this.guard.allow('admin') }, (request, reply) =>
      this.listDelays(request, reply),
    );
  }

  private async ask(request: FastifyRequest, reply: FastifyReply) {
    const dto = askSupportSchema.parse(request.body);
    return reply.send(await this.supportService.ask(currentUser(request), dto));
  }

  private async listDelays(request: FastifyRequest, reply: FastifyReply) {
    const { limit } = listDelaysSchema.parse(request.query);
    return reply.send(await this.supportService.listDelays(limit));
  }
}
