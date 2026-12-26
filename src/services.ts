import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import type { ChatModel } from './ai/chat-model.js';
import { SupportAgent } from './ai/support-agent.js';
import { AuthGuard } from './common/auth.guard.js';
import { RateLimitGuard } from './common/rate-limit.guard.js';
import type { RateLimits } from './common/rate-limits.js';
import type { DispatchQueue } from './queues/dispatch.queue.js';
import { OrderEvents } from './realtime/order-events.js';
import { HealthRepository } from './repositories/health.repository.js';
import { OfferRepository } from './repositories/offer.repository.js';
import { OrderRepository } from './repositories/order.repository.js';
import { PaymentRepository } from './repositories/payment.repository.js';
import { RateLimitRepository } from './repositories/rate-limit.repository.js';
import { RestaurantRepository } from './repositories/restaurant.repository.js';
import { RiderLocationRepository } from './repositories/rider-location.repository.js';
import { UserRepository } from './repositories/user.repository.js';
import { AuthService } from './services/auth.service.js';
import { type DispatchOptions, DispatchService } from './services/dispatch.service.js';
import { EvalService } from './services/eval.service.js';
import { HealthService } from './services/health.service.js';
import { OfferService } from './services/offer.service.js';
import { OrderService } from './services/order.service.js';
import { PaymentService } from './services/payment.service.js';
import { RateLimiter } from './services/rate-limiter.js';
import { RestaurantService } from './services/restaurant.service.js';
import { RiderService } from './services/rider.service.js';
import { SupportService, type SupportOptions } from './services/support.service.js';
import { TokenService } from './services/token.service.js';
import { TrackingService, type TrackingOptions } from './services/tracking.service.js';

export interface ServiceDependencies {
  pool: Pool;
  redis: Redis;
  jwtSecret: string;
  webhookSecret: string;
  createDispatchQueue: (redis: Redis) => DispatchQueue;
  dispatch: DispatchOptions;
  tracking: TrackingOptions;
  support: SupportOptions;
  rateLimits: RateLimits;
  /** Null means support answers come from templates only. */
  chatModel: ChatModel | null;
}

export type Services = ReturnType<typeof createServices>;

export function createServices(dependencies: ServiceDependencies) {
  const { pool, redis, jwtSecret, webhookSecret, dispatch, tracking, support, rateLimits, chatModel } =
    dependencies;
  const users = new UserRepository(pool);
  const orders = new OrderRepository(pool);
  const offers = new OfferRepository(pool);
  const riderLocations = new RiderLocationRepository(redis);
  const dispatchQueue = dependencies.createDispatchQueue(redis);
  const events = new OrderEvents(redis);

  const rateLimiter = new RateLimiter(new RateLimitRepository(redis), rateLimits);
  const tokens = new TokenService(jwtSecret);
  const restaurants = new RestaurantRepository(pool);
  const orderService = new OrderService(orders, restaurants, dispatchQueue, events);
  const paymentService = new PaymentService(new PaymentRepository(pool), webhookSecret);

  const dispatchService = new DispatchService(orders, offers, riderLocations, dispatchQueue, dispatch);

  return {
    healthService: new HealthService(new HealthRepository(pool, redis)),
    guard: new AuthGuard(tokens),
    rateLimit: new RateLimitGuard(rateLimiter),
    riderLocations,
    dispatchQueue,
    orderService,
    authService: new AuthService(users, tokens),
    paymentService,
    restaurantService: new RestaurantService(restaurants),
    riderService: new RiderService(riderLocations),
    offerService: new OfferService(offers, orderService, events, dispatchService),
    dispatchService,
    trackingService: new TrackingService(orderService, orders, riderLocations, events, tracking),
    supportService: new SupportService(
      orderService,
      orders,
      riderLocations,
      chatModel && new SupportAgent(chatModel),
      rateLimiter,
      support,
    ),
    evalService: new EvalService(
      users,
      riderLocations,
      tokens,
      orderService,
      paymentService,
      webhookSecret,
    ),

    async close() {
      await dispatchQueue.close();
      await events.close();
    },
  };
}
