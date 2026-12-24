import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthGuard } from '../common/auth.guard.js';
import { ROLES } from '../common/roles.js';
import { restaurantParamsSchema } from '../dtos/restaurant.dto.js';
import type { RestaurantService } from '../services/restaurant.service.js';

export class RestaurantController {
  private readonly restaurantService: RestaurantService;
  private readonly guard: AuthGuard;

  constructor(restaurantService: RestaurantService, guard: AuthGuard) {
    this.restaurantService = restaurantService;
    this.guard = guard;
  }

  registerRoutes(app: FastifyInstance): void {
    const signedIn = { onRequest: this.guard.allow(...ROLES) };
    app.get('/api/restaurants', signedIn, (request, reply) => this.listRestaurants(request, reply));
    app.get('/api/restaurants/:id', signedIn, (request, reply) => this.getRestaurant(request, reply));
  }

  private async listRestaurants(_request: FastifyRequest, reply: FastifyReply) {
    return reply.send(await this.restaurantService.listRestaurants());
  }

  private async getRestaurant(request: FastifyRequest, reply: FastifyReply) {
    const { id } = restaurantParamsSchema.parse(request.params);
    return reply.send(await this.restaurantService.getRestaurant(id));
  }
}
