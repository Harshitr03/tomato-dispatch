import type { SupportAgent, SupportTool } from '../ai/support-agent.js';
import { findUnsupportedClaim } from '../common/answer-check.js';
import { assessDelay, type DelayReason, type DelayReport, type OrderProgress } from '../common/delay.js';
import { AppError } from '../common/errors.js';
import { estimateSecondsToDelivery } from '../common/eta.js';
import { logger } from '../common/logger.js';
import { toRupees } from '../common/money.js';
import type { OrderStatus } from '../common/order-status.js';
import type { AskSupportDto, DelayDto, DelaysResponseDto, SupportAnswerDto } from '../dtos/support.dto.js';
import type { OrderRepository } from '../repositories/order.repository.js';
import type { RiderLocationRepository } from '../repositories/rider-location.repository.js';
import type { RateLimiter } from './rate-limiter.js';
import type { OrderService } from './order.service.js';
import { describeStage, type OrderSituation, REASON_TEXT, writeTemplateAnswer } from './support-answer.js';
import type { AuthUser } from './token.service.js';

const MAX_ACTIVE_ORDERS = 5_000;
const UUID = /\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi;

export interface SupportOptions {
  aiTimeoutMs: number;
}

export class SupportService {
  private readonly orderService: OrderService;
  private readonly orders: OrderRepository;
  private readonly locations: RiderLocationRepository;
  private readonly agent: SupportAgent | null;
  private readonly rateLimiter: RateLimiter;
  private readonly options: SupportOptions;

  constructor(
    orderService: OrderService,
    orders: OrderRepository,
    locations: RiderLocationRepository,
    agent: SupportAgent | null,
    rateLimiter: RateLimiter,
    options: SupportOptions,
  ) {
    this.orderService = orderService;
    this.orders = orders;
    this.locations = locations;
    this.agent = agent;
    this.rateLimiter = rateLimiter;
    this.options = options;
  }

  async ask(user: AuthUser, dto: AskSupportDto): Promise<SupportAnswerDto> {
    const orderId = dto.order_id ?? dto.question.match(UUID)?.[0] ?? (await this.findCurrentOrder(user));
    await this.orderService.getOrder(user, orderId);

    let situation = await this.loadSituation(orderId);
    const fromAi = await this.askAgent(user, dto.question, situation);
    if (fromAi) {
      const before = situation.order;
      situation = await this.loadSituation(orderId);
      const { status, riderId } = situation.order;
      if (status === before.status && riderId === before.riderId) {
        return toResponse(situation, fromAi.text, 'ai', fromAi.toolsUsed);
      }
      logger.info('[SupportService][ask] order changed while AI was answering', { order_id: orderId });
    }
    return toResponse(situation, writeTemplateAnswer(situation, dto.question, user.role), 'template', []);
  }

  async listDelays(limit: number): Promise<DelaysResponseDto> {
    const active = await this.orders.findActiveProgress(MAX_ACTIVE_ORDERS);
    if (active.length === MAX_ACTIVE_ORDERS) {
      logger.warn('[SupportService][listDelays] too many active orders, newest left out', {
        limit: MAX_ACTIVE_ORDERS,
      });
    }
    const situations = await Promise.all(active.map((order) => this.assess(order)));
    const late = situations
      .filter(({ delay }) => delay.late)
      .sort((a, b) => b.delay.minutesLate - a.delay.minutesLate);

    const byReason: Partial<Record<DelayReason, number>> = {};
    for (const { delay } of late) {
      const { code } = delay.reasons[0]!;
      byReason[code] = (byReason[code] ?? 0) + 1;
    }
    return {
      active_orders: active.length,
      late_orders: late.length,
      by_reason: byReason,
      orders: late.slice(0, limit).map(({ order, delay }) => {
        const { late: _late, ...details } = toDelayDto(delay);
        return { order_id: order.id, status: order.status, ...details };
      }),
    };
  }

  private async findCurrentOrder(user: AuthUser): Promise<string> {
    if (user.role !== 'customer') {
      throw new AppError(400, 'ORDER_ID_REQUIRED', 'Send the order_id you are asking about');
    }
    const orderId = await this.orders.findCurrentId(user.id);
    if (!orderId) throw new AppError(404, 'ORDER_NOT_FOUND', 'You have no orders yet');
    return orderId;
  }

  private async loadSituation(orderId: string): Promise<OrderSituation> {
    const order = await this.orders.findProgress(orderId);
    if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    return this.assess(order);
  }

  private async assess(order: OrderProgress): Promise<OrderSituation> {
    const isMoving = order.riderId && (order.status === 'READY' || order.status === 'PICKED_UP');
    const riderLocation = isMoving ? await this.locations.findOnline(order.riderId!) : null;
    const now = new Date();
    const seconds = estimateSecondsToDelivery({ ...order, riderLocation }, now);
    const hasEta = seconds !== null && order.paidAt !== null && order.status !== 'DELIVERED';
    return {
      order,
      riderIsOnline: riderLocation !== null,
      etaMinutes: hasEta ? Math.max(1, Math.round(seconds / 60)) : null,
      delay: assessDelay(order, riderLocation, now),
    };
  }

  /** Returns null whenever the AI answer cannot be used. */
  private async askAgent(user: AuthUser, question: string, situation: OrderSituation) {
    if (!this.agent) return null;
    const order_id = situation.order.id;
    if ((await this.rateLimiter.take('support_ai', user.id)) > 0) {
      logger.warn('[SupportService][askAgent] daily AI allowance used up', { order_id });
      return null;
    }
    const startedAt = performance.now();
    const duration = () => Math.round(performance.now() - startedAt);
    try {
      const answer = await this.agent.answer(
        question.replace(UUID, 'my order'),
        supportTools(situation),
        AbortSignal.timeout(this.options.aiTimeoutMs),
      );
      const rejected = checkAnswer(answer, situation);
      if (rejected) {
        logger.warn('[SupportService][askAgent] AI answer rejected', {
          order_id,
          reason: rejected,
          duration_ms: duration(),
        });
        return null;
      }
      logger.info('[SupportService][askAgent] AI answered', {
        order_id,
        tools: answer!.toolsUsed,
        duration_ms: duration(),
      });
      return answer;
    } catch (error) {
      logger.error('[SupportService][askAgent] AI unavailable', { order_id, duration_ms: duration(), error });
      return null;
    }
  }
}

function supportTools(situation: OrderSituation): SupportTool[] {
  const { order, delay, etaMinutes, riderIsOnline } = situation;
  const now = Date.now();
  const minutesAgo = (at: Date | null) => (at ? Math.max(0, Math.round((now - at.getTime()) / 60_000)) : null);
  const summary = {
    status: order.status,
    meaning: `The order ${describeStage(situation)}.`,
    is_late: delay.late,
    minutes_late: delay.minutesLate,
    minutes_until_delivery: etaMinutes,
  };
  return [
    {
      name: 'get_order_status',
      description: 'Where the order is now, whether it is paid, its rider, and when it should arrive.',
      run: () => ({
        ...summary,
        payment: order.paidAt ? 'PAID' : 'UNPAID',
        total_rupees: toRupees(order.totalPaise),
        rider_assigned: order.riderId !== null,
        rider_sharing_location: riderIsOnline,
      }),
    },
    {
      name: 'get_delay_report',
      description: 'Whether the order is late, the reasons with the biggest first, and when each step happened.',
      run: () => ({
        ...summary,
        reasons: delay.reasons.map(({ code, minutesOver }) => ({
          reason: REASON_TEXT[code],
          minutes_longer_than_normal: minutesOver,
        })),
        minutes_since: {
          placed: minutesAgo(order.placedAt),
          paid: minutesAgo(order.paidAt),
          accepted: minutesAgo(order.acceptedAt),
          ready: minutesAgo(order.readyAt),
          rider_assigned: minutesAgo(order.assignedAt),
          picked_up: minutesAgo(order.pickedUpAt),
          delivered: minutesAgo(order.deliveredAt),
        },
      }),
    },
  ];
}

function checkAnswer(answer: Awaited<ReturnType<SupportAgent['answer']>>, { order, delay }: OrderSituation) {
  if (!answer) return 'NO_ANSWER';
  if (answer.toolsUsed.length === 0) return 'NO_TOOL_USED';
  const reached: OrderStatus[] = ['PLACED', order.status];
  if (order.acceptedAt) reached.push('ACCEPTED');
  if (order.readyAt) reached.push('READY');
  if (order.pickedUpAt) reached.push('PICKED_UP');
  return findUnsupportedClaim(answer.text, {
    status: order.status,
    reached,
    hasRider: order.riderId !== null,
    late: delay.late,
    numbers: (answer.results.join().match(/\d+(?:\.\d+)?/g) ?? []).map(Number),
  });
}

function toDelayDto({ late, minutesLate, reasons }: DelayReport): DelayDto {
  return {
    late,
    minutes_late: minutesLate,
    primary_reason: reasons[0]?.code ?? null,
    reasons: reasons.map(({ code, minutesOver }) => ({ code, minutes_over: minutesOver })),
  };
}

function toResponse(
  { order, etaMinutes, delay }: OrderSituation,
  answer: string,
  source: SupportAnswerDto['source'],
  toolsUsed: string[],
): SupportAnswerDto {
  return {
    order_id: order.id,
    status: order.status,
    answer,
    eta_minutes: etaMinutes,
    delay: toDelayDto(delay),
    source,
    tools_used: toolsUsed,
  };
}
