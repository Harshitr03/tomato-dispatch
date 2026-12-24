import { AppError } from '../common/errors.js';
import { logger } from '../common/logger.js';
import { toPaise } from '../common/money.js';
import { isValidWebhookSignature } from '../common/webhook-signature.js';
import {
  PAYMENT_SUCCEEDED,
  paymentEventSchema,
  paymentSucceededSchema,
  type WebhookResponseDto,
} from '../dtos/payment.dto.js';
import type { PaymentRepository } from '../repositories/payment.repository.js';

export class PaymentService {
  private readonly payments: PaymentRepository;
  private readonly webhookSecret: string;

  constructor(payments: PaymentRepository, webhookSecret: string) {
    this.payments = payments;
    this.webhookSecret = webhookSecret;
  }

  async handleWebhook(rawBody: Buffer, signature: string): Promise<WebhookResponseDto> {
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (!isValidWebhookSignature(this.webhookSecret, rawBody, signature, nowSeconds)) {
      throw new AppError(401, 'INVALID_SIGNATURE', 'Webhook signature is missing, invalid or expired');
    }

    const body = parseJson(rawBody);
    const { id: eventId, type } = paymentEventSchema.parse(body);
    if (type !== PAYMENT_SUCCEEDED) {
      logger.info('[PaymentService][handleWebhook] event type ignored', { event_id: eventId, type });
      return { received: true, duplicate: false };
    }

    const { data } = paymentSucceededSchema.parse(body);
    const context = { event_id: eventId, order_id: data.order_id };
    const result = await this.payments.record({
      eventId,
      orderId: data.order_id,
      amountPaise: toPaise(data.amount),
    });

    switch (result.outcome) {
      case 'order_not_found':
        throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
      case 'amount_mismatch':
        throw new AppError(422, 'AMOUNT_MISMATCH', 'Amount does not match the order total');
      case 'duplicate':
        logger.info('[PaymentService][handleWebhook] duplicate event ignored', context);
        return { received: true, duplicate: true };
      case 'recorded':
        if (result.alreadyPaid || result.orderStatus === 'CANCELLED') {
          logger.warn('[PaymentService][handleWebhook] payment needs a refund', {
            ...context,
            status: result.orderStatus,
            already_paid: result.alreadyPaid,
          });
        } else {
          logger.info('[PaymentService][handleWebhook] order paid', context);
        }
        return { received: true, duplicate: false };
    }
  }
}

function parseJson(rawBody: Buffer): unknown {
  try {
    return JSON.parse(rawBody.toString('utf8'));
  } catch {
    throw new AppError(400, 'BAD_REQUEST', 'Body is not valid JSON');
  }
}
