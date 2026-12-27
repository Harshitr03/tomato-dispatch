import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { type AuthGuard, currentUser } from '../common/auth.guard.js';
import { createActorsSchema, payOrderSchema, playKitchenSchema } from '../dtos/eval.dto.js';
import type { EvalService } from '../services/eval.service.js';

export class EvalController {
  private readonly evalService: EvalService;
  private readonly guard: AuthGuard;

  constructor(evalService: EvalService, guard: AuthGuard) {
    this.evalService = evalService;
    this.guard = guard;
  }

  registerRoutes(app: FastifyInstance): void {
    app.post('/api/eval/actors', (request, reply) => this.createActors(request, reply));
    app.post('/api/eval/payments', { onRequest: this.guard.allow('customer') }, (request, reply) =>
      this.payOrder(request, reply),
    );
    app.post('/api/eval/kitchen', { onRequest: this.guard.allow('customer') }, (request, reply) =>
      this.playKitchen(request, reply),
    );
  }

  private async payOrder(request: FastifyRequest, reply: FastifyReply) {
    const dto = payOrderSchema.parse(request.body);
    return reply.send(await this.evalService.payOrder(currentUser(request), dto.order_id));
  }

  private async playKitchen(request: FastifyRequest, reply: FastifyReply) {
    const dto = playKitchenSchema.parse(request.body);
    return reply.send(await this.evalService.playKitchen(currentUser(request), dto.order_id));
  }

  private async createActors(request: FastifyRequest, reply: FastifyReply) {
    const dto = createActorsSchema.parse(request.body);
    return reply.status(201).send(await this.evalService.createActors(dto));
  }
}
