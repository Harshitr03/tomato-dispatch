import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { HealthService } from '../services/health.service.js';

export class HealthController {
  private readonly healthService: HealthService;

  constructor(healthService: HealthService) {
    this.healthService = healthService;
  }

  registerRoutes(app: FastifyInstance): void {
    app.get('/health', (request, reply) => this.checkHealth(request, reply));
  }

  private async checkHealth(_request: FastifyRequest, reply: FastifyReply) {
    const health = await this.healthService.check();
    return reply
      .code(health.status === 'unavailable' ? 503 : 200)
      .header('cache-control', 'no-store')
      .send(health);
  }
}
