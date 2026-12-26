import { AppError } from '../common/errors.js';
import { logger } from '../common/logger.js';
import type { OrderResponseDto } from '../dtos/order.dto.js';
import type { RiderOffersResponseDto } from '../dtos/rider.dto.js';
import type { OrderEvents } from '../realtime/order-events.js';
import type { OfferRepository } from '../repositories/offer.repository.js';
import type { DispatchService } from './dispatch.service.js';
import type { OrderService } from './order.service.js';
import type { AuthUser } from './token.service.js';

export class OfferService {
  private readonly offers: OfferRepository;
  private readonly orderService: OrderService;
  private readonly events: OrderEvents;
  private readonly dispatchService: DispatchService;

  constructor(
    offers: OfferRepository,
    orderService: OrderService,
    events: OrderEvents,
    dispatchService: DispatchService,
  ) {
    this.offers = offers;
    this.orderService = orderService;
    this.events = events;
    this.dispatchService = dispatchService;
  }

  async listOffers(user: AuthUser, riderId: string): Promise<RiderOffersResponseDto> {
    assertSelf(user, riderId);
    // Riders ask whenever they are free, which is exactly when a lost order could still be delivered.
    await this.dispatchService.recoverLost();
    const offers = await this.offers.listPending(riderId);
    return { offers: offers.map((offer) => ({ offer_id: offer.offerId, order_id: offer.orderId })) };
  }

  async acceptOffer(user: AuthUser, riderId: string, offerId: string): Promise<OrderResponseDto> {
    assertSelf(user, riderId);
    const result = await this.offers.accept(offerId, riderId);
    switch (result.outcome) {
      case 'not_found':
        throw new AppError(404, 'OFFER_NOT_FOUND', 'Offer not found');
      case 'expired':
        throw new AppError(409, 'OFFER_EXPIRED', 'Offer has expired');
      case 'order_unavailable':
        throw new AppError(409, 'OFFER_UNAVAILABLE', 'Order no longer needs a rider');
      case 'accepted':
        logger.info('[OfferService][acceptOffer] rider assigned', {
          order_id: result.orderId,
          offer_id: offerId,
        });
        await this.events.publishOrderChange(result.orderId, { status: 'READY', rider_id: riderId });
        return this.orderService.getOrder(user, result.orderId);
      case 'already_accepted':
        return this.orderService.getOrder(user, result.orderId);
    }
  }
}

function assertSelf(user: AuthUser, riderId: string): void {
  if (user.id !== riderId) {
    throw new AppError(403, 'FORBIDDEN', 'Riders can only use their own offers');
  }
}
