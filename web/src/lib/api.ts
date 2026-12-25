import type { AuthResponseDto } from '../../../src/dtos/auth.dto.js';
import type { CreateOrderDto, OrderResponseDto, OrdersResponseDto } from '../../../src/dtos/order.dto.js';
import type { RestaurantResponseDto, RestaurantsResponseDto } from '../../../src/dtos/restaurant.dto.js';
import type { SupportAnswerDto } from '../../../src/dtos/support.dto.js';
import { expireSession, readToken } from './session';

export type { OrderResponseDto, RestaurantResponseDto, RestaurantsResponseDto, SupportAnswerDto };

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Throws ApiError for any response that is not a success. */
export async function send(path: string, init: RequestInit = {}): Promise<Response> {
  const token = readToken();
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers: { ...(token && { authorization: `Bearer ${token}` }), ...init.headers },
    });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new ApiError(0, 'OFFLINE', 'Can’t reach Tomato. Check your connection and try again.');
  }
  if (response.ok) return response;

  const body = await response.json().catch(() => null);
  const code: string = body?.error?.code ?? 'UNKNOWN';
  if (code === 'UNAUTHENTICATED') expireSession();
  if (code === 'RATE_LIMITED') {
    const seconds = response.headers.get('retry-after');
    throw new ApiError(429, code, `Too many tries. Wait ${seconds} seconds, then try again.`);
  }
  if (response.status >= 500) {
    throw new ApiError(response.status, code, 'Something broke on our side. Try again in a moment.');
  }
  throw new ApiError(response.status, code, body?.error?.message ?? 'That didn’t work. Try again.');
}

const get = async <T>(path: string, signal?: AbortSignal): Promise<T> => (await send(path, { signal })).json();
const post = async <T>(path: string, body: object, headers = {}): Promise<T> =>
  (
    await send(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
  ).json();

export const api = {
  register: (email: string, password: string) =>
    post<AuthResponseDto>('/api/auth/register', { role: 'customer', email, password }),
  login: (email: string, password: string) => post<AuthResponseDto>('/api/auth/login', { email, password }),
  restaurants: (signal: AbortSignal) => get<RestaurantsResponseDto>('/api/restaurants', signal),
  restaurant: (id: string, signal?: AbortSignal) => get<RestaurantResponseDto>(`/api/restaurants/${id}`, signal),
  orders: (signal: AbortSignal) => get<OrdersResponseDto>('/api/orders', signal),
  order: (id: string, signal?: AbortSignal) => get<OrderResponseDto>(`/api/orders/${id}`, signal),
  placeOrder: (order: CreateOrderDto, key: string) =>
    post<OrderResponseDto>('/api/orders', order, { 'idempotency-key': key }),
  cancelOrder: (id: string) => post<OrderResponseDto>(`/api/orders/${id}/status`, { status: 'CANCELLED' }),
  payOrder: (id: string) => post<object>('/api/eval/payments', { order_id: id }),
  ask: (orderId: string, question: string) =>
    post<SupportAnswerDto>('/api/support/ask', { order_id: orderId, question }),
};
