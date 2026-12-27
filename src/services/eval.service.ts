import { AppError } from '../common/errors.js';
import type { Location } from '../common/geo.js';
import type { OrderStatus } from '../common/order-status.js';
import type { Role } from '../common/roles.js';
import type { CreateActorsDto, CreateActorsResponseDto } from '../dtos/eval.dto.js';
import { signWebhook } from '../common/webhook-signature.js';
import type { OrderResponseDto } from '../dtos/order.dto.js';
import { PAYMENT_SUCCEEDED, type WebhookResponseDto } from '../dtos/payment.dto.js';
import type { RiderLocationRepository } from '../repositories/rider-location.repository.js';
import type { UserRepository } from '../repositories/user.repository.js';
import type { OrderService } from './order.service.js';
import type { PaymentService } from './payment.service.js';
import type { AuthUser, TokenService } from './token.service.js';

const METRES_PER_DEGREE = 111_195;
const KITCHEN_STEPS: Partial<Record<OrderStatus, OrderStatus>> = { PLACED: 'ACCEPTED', ACCEPTED: 'READY' };

export class EvalService {
  private readonly users: UserRepository;
  private readonly locations: RiderLocationRepository;
  private readonly tokens: TokenService;
  private readonly orderService: OrderService;
  private readonly paymentService: PaymentService;
  private readonly webhookSecret: string;

  constructor(
    users: UserRepository,
    locations: RiderLocationRepository,
    tokens: TokenService,
    orderService: OrderService,
    paymentService: PaymentService,
    webhookSecret: string,
  ) {
    this.users = users;
    this.locations = locations;
    this.tokens = tokens;
    this.orderService = orderService;
    this.paymentService = paymentService;
    this.webhookSecret = webhookSecret;
  }

  /** Plays the payment provider, so a browser can pay without ever holding the webhook secret. */
  async payOrder(user: AuthUser, orderId: string): Promise<WebhookResponseDto> {
    const order = await this.orderService.getOrder(user, orderId);
    const event = { id: `evt_test_${order.id}`, type: PAYMENT_SUCCEEDED, data: { order_id: order.id, amount: order.total } };
    const body = Buffer.from(JSON.stringify(event));
    const signature = signWebhook(this.webhookSecret, body, Math.floor(Date.now() / 1000));
    return this.paymentService.handleWebhook(body, signature);
  }

  /** Plays the restaurant for one step, so a customer can see their order move without anyone in the kitchen. */
  async playKitchen(user: AuthUser, orderId: string): Promise<OrderResponseDto> {
    const order = await this.orderService.getOrder(user, orderId);
    const next = KITCHEN_STEPS[order.status];
    if (!next) throw new AppError(409, 'ILLEGAL_TRANSITION', `The kitchen has nothing to do while an order is ${order.status}`);
    return this.orderService.changeStatus({ id: order.restaurant_id, role: 'restaurant' }, orderId, next);
  }

  async createActors(dto: CreateActorsDto): Promise<CreateActorsResponseDto> {
    const [riders, restaurants, customers] = await Promise.all([
      this.users.createTestRiders(dto.riders, dto.rider_capacity),
      this.users.createTestRestaurants(dto.restaurants, dto.near),
      this.users.createTestCustomers(dto.customers),
    ]);
    await Promise.all(riders.map((id) => this.locations.save(id, startingPoint(dto.near))));

    const withToken = (role: Role) => async (id: string) => ({
      id,
      token: await this.tokens.issue({ id, role }),
    });
    return {
      riders: (await Promise.all(riders.map(withToken('rider')))).map((rider) => ({
        ...rider,
        capacity: dto.rider_capacity,
      })),
      restaurants: await Promise.all(restaurants.map(withToken('restaurant'))),
      customers: await Promise.all(customers.map(withToken('customer'))),
    };
  }
}

// 2-3 km out: online straight away, but never nearer than a rider a test deliberately places close by.
function startingPoint(near: Location): Location {
  const angle = Math.random() * 2 * Math.PI;
  const degrees = (2_000 + Math.random() * 1_000) / METRES_PER_DEGREE;
  const lat = near.lat + degrees * Math.cos(angle);
  const lng = near.lng + (degrees * Math.sin(angle)) / Math.cos((near.lat * Math.PI) / 180);
  return { lat: Math.max(-85, Math.min(85, lat)), lng: ((lng + 540) % 360) - 180 };
}
