import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { type AuthGuard, currentUser } from '../common/auth.guard.js';
import type { RateLimitGuard } from '../common/rate-limit.guard.js';
import { ROLES } from '../common/roles.js';
import {
  createOrderHeadersSchema,
  createOrderSchema,
  listOrdersSchema,
  orderParamsSchema,
  updateOrderStatusSchema,
} from '../dtos/order.dto.js';
import type { OrderService } from '../services/order.service.js';

export class OrderController {
  private readonly orderService: OrderService;
  private readonly guard: AuthGuard;
  private readonly rateLimit: RateLimitGuard;

  constructor(orderService: OrderService, guard: AuthGuard, rateLimit: RateLimitGuard) {
    this.orderService = orderService;
    this.guard = guard;
    this.rateLimit = rateLimit;
  }

  registerRoutes(app: FastifyInstance): void {
    app.post(
      '/api/orders',
      { onRequest: [this.guard.allow('customer'), this.rateLimit.perUser('create_order')] },
      (request, reply) => this.createOrder(request, reply),
    );
    app.get('/api/orders', { onRequest: this.guard.allow('customer', 'restaurant', 'rider') }, (request, reply) =>
      this.listOrders(request, reply),
    );
    app.get('/api/orders/:id', { onRequest: this.guard.allow(...ROLES) }, (request, reply) =>
      this.getOrder(request, reply),
    );
    app.post('/api/orders/:id/status', { onRequest: this.guard.allow(...ROLES) }, (request, reply) =>
      this.updateStatus(request, reply),
    );
  }

  private async listOrders(request: FastifyRequest, reply: FastifyReply) {
    const dto = listOrdersSchema.parse(request.query);
    return reply.send(await this.orderService.listOrders(currentUser(request), dto));
  }

  private async getOrder(request: FastifyRequest, reply: FastifyReply) {
    const { id } = orderParamsSchema.parse(request.params);
    return reply.send(await this.orderService.getOrder(currentUser(request), id));
  }

  private async updateStatus(request: FastifyRequest, reply: FastifyReply) {
    const { id } = orderParamsSchema.parse(request.params);
    const { status } = updateOrderStatusSchema.parse(request.body);
    return reply.send(await this.orderService.changeStatus(currentUser(request), id, status));
  }

  private async createOrder(request: FastifyRequest, reply: FastifyReply) {
    const { 'idempotency-key': idempotencyKey } = createOrderHeadersSchema.parse(request.headers);
    const dto = createOrderSchema.parse(request.body);
    const { order, replayed } = await this.orderService.placeOrder(
      currentUser(request).id,
      dto,
      idempotencyKey,
    );
    if (replayed) reply.header('idempotent-replayed', 'true');
    return reply.status(201).send(order);
  }
}
