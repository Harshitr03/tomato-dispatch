import { createHash } from 'node:crypto';
import { AppError } from '../common/errors.js';
import { logger } from '../common/logger.js';
import { toPaise, toRupees } from '../common/money.js';
import { type OrderStatus, rolesAllowedToMove } from '../common/order-status.js';
import type { CreateOrderDto, ListOrdersDto, OrderResponseDto, OrdersResponseDto } from '../dtos/order.dto.js';
import type { DispatchQueue } from '../queues/dispatch.queue.js';
import type { OrderEvents } from '../realtime/order-events.js';
import type { Order, OrderRepository } from '../repositories/order.repository.js';
import type { MenuItem, RestaurantRepository } from '../repositories/restaurant.repository.js';
import type { AuthUser } from './token.service.js';

export class OrderService {
  private readonly orders: OrderRepository;
  private readonly restaurants: RestaurantRepository;
  private readonly dispatchQueue: DispatchQueue;
  private readonly events: OrderEvents;

  constructor(
    orders: OrderRepository,
    restaurants: RestaurantRepository,
    dispatchQueue: DispatchQueue,
    events: OrderEvents,
  ) {
    this.orders = orders;
    this.restaurants = restaurants;
    this.dispatchQueue = dispatchQueue;
    this.events = events;
  }

  async placeOrder(
    customerId: string,
    dto: CreateOrderDto,
    idempotencyKey: string,
  ): Promise<{ order: OrderResponseDto; replayed: boolean }> {
    const restaurant = await this.restaurants.findById(dto.restaurant_id);
    if (!restaurant) throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant not found');

    const items = dto.items.map((item) => ({
      name: item.name,
      quantity: item.quantity,
      pricePaise: toPaise(item.price),
    }));
    const totalPaise = items.reduce((sum, item) => sum + item.pricePaise * item.quantity, 0);

    const requestHash = hashRequest(dto);
    if (!matchesMenu(items, restaurant.menu)) {
      // The menu may have changed since this same request succeeded, and a retry must still get its order.
      if (await this.orders.findByIdempotencyKey(customerId, idempotencyKey)) {
        return this.replayOrder(customerId, idempotencyKey, requestHash);
      }
      throw new AppError(422, 'MENU_CHANGED', 'A dish or price does not match the menu');
    }

    const order = await this.orders.create({
      idempotencyKey,
      requestHash,
      customerId,
      restaurantId: dto.restaurant_id,
      status: 'PLACED',
      totalPaise,
      dropoff: dto.dropoff,
      items,
    });
    if (!order) return this.replayOrder(customerId, idempotencyKey, requestHash);

    logger.info('[OrderService][placeOrder] order placed', {
      order_id: order.id,
      restaurant_id: order.restaurantId,
      item_count: items.length,
    });
    return { order: toResponse(order), replayed: false };
  }

  async getOrder(user: AuthUser, orderId: string): Promise<OrderResponseDto> {
    return toResponse(await this.findVisibleOrder(user, orderId));
  }

  async listOrders(user: AuthUser, { status, limit, cursor }: ListOrdersDto): Promise<OrdersResponseDto> {
    if (user.role === 'admin') throw new Error('Admins have no orders of their own');
    // One extra row tells whether there is another page.
    const found = await this.orders.findPage({ role: user.role, id: user.id }, { statuses: status, cursor, limit: limit + 1 });
    const page = found.slice(0, limit);
    return { orders: page.map(toResponse), next_cursor: found.length > limit ? page.at(-1)!.id : null };
  }

  async changeStatus(user: AuthUser, orderId: string, to: OrderStatus): Promise<OrderResponseDto> {
    const order = await this.findVisibleOrder(user, orderId);
    const from = order.status;

    const allowedRoles = rolesAllowedToMove(from, to);
    if (!allowedRoles) {
      throw new AppError(409, 'ILLEGAL_TRANSITION', `Order cannot move from ${from} to ${to}`);
    }
    if (!allowedRoles.includes(user.role)) {
      throw new AppError(403, 'FORBIDDEN', `Role '${user.role}' cannot move an order from ${from} to ${to}`);
    }

    if (to === 'ACCEPTED' && !order.paidAt) {
      throw new AppError(409, 'PAYMENT_REQUIRED', 'Order has not been paid for yet');
    }

    if (!(await this.orders.updateStatus(order.id, from, to, user.id))) {
      throw new AppError(409, 'ORDER_CHANGED', `Order is no longer ${from}; fetch it and try again`);
    }
    logger.info('[OrderService][changeStatus] status changed', { order_id: order.id, from, to });
    await this.events.publishOrderChange(order.id, { status: to, rider_id: order.riderId });
    if (to === 'READY') await this.requestDispatch(order.id);
    return toResponse({ ...order, status: to });
  }

  private async requestDispatch(orderId: string): Promise<void> {
    try {
      await this.dispatchQueue.enqueue(orderId);
    } catch (error) {
      // The status is already saved, so the request must succeed; the order is found and queued again later.
      logger.error('[OrderService][requestDispatch] could not queue order', { order_id: orderId, error });
    }
  }

  private async findVisibleOrder(user: AuthUser, orderId: string): Promise<Order> {
    const order = await this.orders.findById(orderId);
    if (!order || !canSee(user, order)) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    }
    return order;
  }

  private async replayOrder(customerId: string, idempotencyKey: string, requestHash: string) {
    const existing = await this.orders.findByIdempotencyKey(customerId, idempotencyKey);
    if (!existing) throw new Error('Order missing after idempotency conflict');
    if (existing.requestHash !== requestHash) {
      throw new AppError(
        422,
        'IDEMPOTENCY_KEY_REUSED',
        'Idempotency-Key was already used with a different request',
      );
    }
    logger.info('[OrderService][replayOrder] returning existing order', { order_id: existing.id });
    return { order: toResponse(existing), replayed: true };
  }
}

/** Restaurants without a menu, such as test ones, accept any dish. */
function matchesMenu(items: Order['items'], menu: MenuItem[]): boolean {
  if (menu.length === 0) return true;
  const prices = new Map(menu.map((dish) => [dish.name, dish.pricePaise]));
  return items.every((item) => prices.get(item.name) === item.pricePaise);
}

function canSee(user: AuthUser, order: Order): boolean {
  switch (user.role) {
    case 'customer':
      return order.customerId === user.id;
    case 'restaurant':
      return order.restaurantId === user.id;
    case 'rider':
      return order.riderId === user.id;
    case 'admin':
      return true;
  }
}

// dto comes from Zod, which emits keys in schema order, so client field order cannot change the hash.
function hashRequest(dto: CreateOrderDto): string {
  return createHash('sha256').update(JSON.stringify(dto)).digest('hex');
}

function toResponse(order: Order): OrderResponseDto {
  return {
    id: order.id,
    status: order.status,
    total: toRupees(order.totalPaise),
    payment_status: order.paidAt ? 'PAID' : 'UNPAID',
    customer_id: order.customerId,
    restaurant_id: order.restaurantId,
    rider_id: order.riderId,
    items: order.items.map((item) => ({
      name: item.name,
      quantity: item.quantity,
      price: toRupees(item.pricePaise),
    })),
    dropoff: order.dropoff,
    created_at: order.createdAt.toISOString(),
  };
}
