import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { RateLimitGuard } from '../common/rate-limit.guard.js';
import { restaurantParamsSchema } from '../dtos/restaurant.dto.js';
import type { RestaurantService } from '../services/restaurant.service.js';

export class RestaurantController {
  private readonly restaurantService: RestaurantService;
  private readonly rateLimit: RateLimitGuard;

  constructor(restaurantService: RestaurantService, rateLimit: RateLimitGuard) {
    this.restaurantService = restaurantService;
    this.rateLimit = rateLimit;
  }

  registerRoutes(app: FastifyInstance): void {
    const limited = { onRequest: this.rateLimit.perAddress('browse') };
    app.get('/api/restaurants', limited, (request, reply) => this.listRestaurants(request, reply));
    app.get('/api/restaurants/:id', limited, (request, reply) => this.getRestaurant(request, reply));
  }

  private async listRestaurants(_request: FastifyRequest, reply: FastifyReply) {
    return reply.send(await this.restaurantService.listRestaurants());
  }

  private async getRestaurant(request: FastifyRequest, reply: FastifyReply) {
    const { id } = restaurantParamsSchema.parse(request.params);
    return reply.send(await this.restaurantService.getRestaurant(id));
  }
}
