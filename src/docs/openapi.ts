import type { StaticDocumentSpec } from '@fastify/swagger';
import { z } from 'zod';
import { RATE_LIMITS, type RateLimitName } from '../common/rate-limits.js';
import { ROLES, type Role } from '../common/roles.js';
import { authResponseSchema, loginSchema, registerSchema } from '../dtos/auth.dto.js';
import { locationSchema } from '../dtos/common.dto.js';
import { createActorsResponseSchema, createActorsSchema, payOrderSchema, playKitchenSchema } from '../dtos/eval.dto.js';
import { healthResponseSchema } from '../dtos/health.dto.js';
import {
  createOrderHeadersSchema,
  createOrderSchema,
  listOrdersSchema,
  orderParamsSchema,
  orderResponseSchema,
  ordersResponseSchema,
  updateOrderStatusSchema,
} from '../dtos/order.dto.js';
import { paymentSucceededSchema, webhookResponseSchema } from '../dtos/payment.dto.js';
import { restaurantParamsSchema, restaurantResponseSchema, restaurantsResponseSchema } from '../dtos/restaurant.dto.js';
import {
  nearbyRidersResponseSchema,
  nearbyRidersSchema,
  offerParamsSchema,
  riderOffersResponseSchema,
  riderParamsSchema,
  riderPingResponseSchema,
} from '../dtos/rider.dto.js';
import {
  askSupportSchema,
  delaysResponseSchema,
  listDelaysSchema,
  supportAnswerSchema,
} from '../dtos/support.dto.js';
import { trackingMessageSchema } from '../dtos/tracking.dto.js';

const errorSchema = z.object({
  error: z.object({
    code: z.string().describe('Stable, so clients can check it'),
    message: z.string(),
    details: z.array(z.object({ field: z.string(), message: z.string() })).describe('Set for VALIDATION_ERROR'),
    request_id: z.string().describe('Also sent as the x-request-id header'),
  }),
});

const REQUESTS = {
  Register: registerSchema,
  Login: loginSchema,
  CreateOrder: createOrderSchema,
  UpdateOrderStatus: updateOrderStatusSchema,
  PaymentSucceeded: paymentSucceededSchema,
  Location: locationSchema,
  AskSupport: askSupportSchema,
  CreateActors: createActorsSchema,
  PayOrder: payOrderSchema,
  PlayKitchen: playKitchenSchema,
};

const RESPONSES = {
  Health: healthResponseSchema,
  Auth: authResponseSchema,
  Order: orderResponseSchema,
  Orders: ordersResponseSchema,
  Restaurants: restaurantsResponseSchema,
  Restaurant: restaurantResponseSchema,
  TrackingMessage: trackingMessageSchema,
  WebhookResult: webhookResponseSchema,
  RiderPing: riderPingResponseSchema,
  RiderOffers: riderOffersResponseSchema,
  NearbyRiders: nearbyRidersResponseSchema,
  SupportAnswer: supportAnswerSchema,
  Delays: delaysResponseSchema,
  Actors: createActorsResponseSchema,
  Error: errorSchema,
};

interface Operation {
  method: 'get' | 'post';
  path: string;
  tag: string;
  summary: string;
  description?: string;
  /** Leave out for routes that need no token. */
  roles?: readonly Role[];
  tokenInQuery?: boolean;
  rateLimit?: RateLimitName;
  params?: z.ZodObject;
  query?: z.ZodObject;
  headers?: z.ZodObject;
  body?: { schema: keyof typeof REQUESTS; example: unknown };
  success: { status: 200 | 201; schema: keyof typeof RESPONSES; contentType?: string };
  errors?: Record<number, string>;
  /** For errors that do not use the shared Error shape. */
  errorSchema?: keyof typeof RESPONSES;
}

const PLACE = { lat: 12.98, lng: 77.6 };
const RESTAURANT_ID = '11111111-1111-4111-8111-111111111111';
const ORDER_NOT_FOUND = '`ORDER_NOT_FOUND`: no such order, or not yours to see';

const OPERATIONS: Operation[] = [
  {
    method: 'get',
    path: '/health',
    tag: 'Server',
    summary: 'Check that the server can take requests',
    description: '`degraded` means Redis is down: orders can still be placed, but dispatch and live updates wait for it.',
    success: { status: 200, schema: 'Health' },
    errors: { 503: '`unavailable`: Postgres is down' },
    errorSchema: 'Health',
  },
  {
    method: 'post',
    path: '/api/auth/register',
    tag: 'Accounts',
    summary: 'Create an account',
    rateLimit: 'register',
    description: 'A restaurant also needs `name` and `location`. Admins cannot register.',
    body: { schema: 'Register', example: { role: 'customer', email: 'me@example.com', password: 'correct-horse' } },
    success: { status: 201, schema: 'Auth' },
    errors: { 409: '`EMAIL_TAKEN`' },
  },
  {
    method: 'post',
    path: '/api/auth/login',
    tag: 'Accounts',
    summary: 'Get a new token',
    rateLimit: 'login',
    description: 'Tokens last 24 hours.',
    body: { schema: 'Login', example: { email: 'me@example.com', password: 'correct-horse' } },
    success: { status: 200, schema: 'Auth' },
    errors: { 401: '`INVALID_CREDENTIALS`' },
  },
  {
    method: 'post',
    path: '/api/orders',
    tag: 'Orders',
    summary: 'Place an order',
    rateLimit: 'create_order',
    description:
      'Safe to retry: the same `Idempotency-Key` and body return the same order, with an `idempotent-replayed: true` header.',
    roles: ['customer'],
    headers: createOrderHeadersSchema,
    body: {
      schema: 'CreateOrder',
      example: {
        restaurant_id: RESTAURANT_ID,
        items: [{ name: 'Paneer Tikka', quantity: 2, price: 249.5 }],
        dropoff: PLACE,
      },
    },
    success: { status: 201, schema: 'Order' },
    errors: {
      404: '`RESTAURANT_NOT_FOUND`',
      422: '`IDEMPOTENCY_KEY_REUSED`: the key was used with a different body. `MENU_CHANGED`: a dish or price does not match the menu',
    },
  },
  {
    method: 'get',
    path: '/api/restaurants',
    tag: 'Restaurants',
    summary: 'List restaurants that have a menu',
    rateLimit: 'browse',
    success: { status: 200, schema: 'Restaurants' },
  },
  {
    method: 'get',
    path: '/api/restaurants/{id}',
    tag: 'Restaurants',
    summary: 'Get a restaurant and its menu',
    rateLimit: 'browse',
    params: restaurantParamsSchema,
    success: { status: 200, schema: 'Restaurant' },
    errors: { 404: '`RESTAURANT_NOT_FOUND`' },
  },
  {
    method: 'get',
    path: '/api/orders',
    tag: 'Orders',
    summary: 'List my orders',
    description:
      'Newest first. Customers see what they ordered, restaurants what was ordered from them, and riders what they were assigned.',
    roles: ['customer', 'restaurant', 'rider'],
    query: listOrdersSchema,
    success: { status: 200, schema: 'Orders' },
  },
  {
    method: 'get',
    path: '/api/orders/{id}',
    tag: 'Orders',
    summary: 'Get an order',
    description: 'For its customer, its restaurant, its assigned rider, or an admin.',
    roles: ROLES,
    params: orderParamsSchema,
    success: { status: 200, schema: 'Order' },
    errors: { 404: ORDER_NOT_FOUND },
  },
  {
    method: 'post',
    path: '/api/orders/{id}/status',
    tag: 'Orders',
    summary: 'Move an order to its next status',
    description: [
      '- PLACED → ACCEPTED → READY: its restaurant',
      '- READY → PICKED_UP → DELIVERED: its assigned rider',
      '- PLACED → CANCELLED: its customer, its restaurant, or an admin',
      '- ACCEPTED → CANCELLED: its restaurant or an admin',
      '- READY → CANCELLED: an admin',
      '',
      'An order must be paid before it can be accepted.',
    ].join('\n'),
    roles: ROLES,
    params: orderParamsSchema,
    body: { schema: 'UpdateOrderStatus', example: { status: 'ACCEPTED' } },
    success: { status: 200, schema: 'Order' },
    errors: {
      404: ORDER_NOT_FOUND,
      409: '`ILLEGAL_TRANSITION`, `PAYMENT_REQUIRED`, or `ORDER_CHANGED` if someone else moved it first',
    },
  },
  {
    method: 'get',
    path: '/api/orders/{id}/track',
    tag: 'Orders',
    summary: 'Follow an order live (Server-Sent Events)',
    description:
      'Each `data:` line is a TrackingMessage holding the full current state. The stream stays open until the order is delivered or cancelled, so use `EventSource` or `curl -N` rather than "Try it out". A browser `EventSource` cannot set headers, so it can send `?token=` instead.',
    roles: ROLES,
    tokenInQuery: true,
    params: orderParamsSchema,
    success: { status: 200, schema: 'TrackingMessage', contentType: 'text/event-stream' },
    errors: { 404: ORDER_NOT_FOUND },
  },
  {
    method: 'post',
    path: '/api/payments/webhook',
    tag: 'Payments',
    summary: 'Receive a payment event',
    description:
      'The signature covers the exact bytes of the body and is valid for 5 minutes. A repeated event id returns `duplicate: true` and changes nothing. Other event types are accepted and ignored. `amount` is in rupees.',
    headers: z.object({
      'X-Signature': z
        .string()
        .describe('`t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`'),
    }),
    body: {
      schema: 'PaymentSucceeded',
      example: { id: 'evt_1', type: 'payment.succeeded', data: { order_id: RESTAURANT_ID, amount: 499 } },
    },
    success: { status: 200, schema: 'WebhookResult' },
    errors: {
      401: '`INVALID_SIGNATURE`: missing, forged or too old',
      404: '`ORDER_NOT_FOUND`',
      422: "`AMOUNT_MISMATCH`: not the order's total",
    },
  },
  {
    method: 'post',
    path: '/api/riders/{id}/location',
    tag: 'Riders',
    summary: "Report the rider's position",
    rateLimit: 'rider_location',
    description: 'Send every 5 seconds. A rider silent for 60 seconds is offline. Riders can only report their own.',
    roles: ['rider'],
    params: riderParamsSchema,
    body: { schema: 'Location', example: PLACE },
    success: { status: 200, schema: 'RiderPing' },
  },
  {
    method: 'get',
    path: '/api/riders/nearby',
    tag: 'Riders',
    summary: 'List online riders, nearest first',
    roles: ['admin'],
    query: nearbyRidersSchema,
    success: { status: 200, schema: 'NearbyRiders' },
  },
  {
    method: 'get',
    path: '/api/riders/{id}/offers',
    tag: 'Riders',
    summary: "List the rider's open offers",
    roles: ['rider'],
    params: riderParamsSchema,
    success: { status: 200, schema: 'RiderOffers' },
  },
  {
    method: 'post',
    path: '/api/riders/{id}/offers/{offerId}/accept',
    tag: 'Riders',
    summary: 'Accept an offer',
    description: 'Offers last 30 seconds. Returns the order, now assigned to this rider. Safe to repeat.',
    roles: ['rider'],
    params: offerParamsSchema,
    success: { status: 200, schema: 'Order' },
    errors: {
      404: '`OFFER_NOT_FOUND`',
      409: '`OFFER_EXPIRED`, or `OFFER_UNAVAILABLE` if the order no longer needs a rider',
    },
  },
  {
    method: 'post',
    path: '/api/support/ask',
    tag: 'Support',
    summary: 'Ask about an order',
    rateLimit: 'support_ask',
    description:
      'Answers from real order data. A customer can leave out `order_id` to ask about their newest active order; everyone else must send it. AI wording is limited to about 20 answers a day per user, then answers come from a template.',
    roles: ROLES,
    body: { schema: 'AskSupport', example: { question: 'Why is it late?' } },
    success: { status: 200, schema: 'SupportAnswer' },
    errors: { 400: '`VALIDATION_ERROR` or `ORDER_ID_REQUIRED`', 404: ORDER_NOT_FOUND },
  },
  {
    method: 'get',
    path: '/api/support/delays',
    tag: 'Support',
    summary: 'List late orders with their reasons',
    description: 'Worst first. `by_reason` counts the main reason of every late order, not only the ones listed.',
    roles: ['admin'],
    query: listDelaysSchema,
    success: { status: 200, schema: 'Delays' },
  },
];

const EVAL_OPERATIONS: Operation[] = [
  {
    method: 'post',
    path: '/api/eval/actors',
    tag: 'Testing',
    summary: 'Create test accounts and get their tokens',
    description: 'Only available when `EVAL_HOOKS_ENABLED=true`. The quickest way to get tokens to try this API.',
    body: { schema: 'CreateActors', example: { riders: 2, restaurants: 1, customers: 1, near: PLACE, rider_capacity: 2 } },
    success: { status: 201, schema: 'Actors' },
  },
  {
    method: 'post',
    path: '/api/eval/payments',
    tag: 'Testing',
    summary: 'Pay an order without a payment provider',
    description: 'Only available when `EVAL_HOOKS_ENABLED=true`. Sends a signed event through the payment webhook code.',
    roles: ['customer'],
    body: { schema: 'PayOrder', example: { order_id: RESTAURANT_ID } },
    success: { status: 200, schema: 'WebhookResult' },
    errors: { 404: ORDER_NOT_FOUND },
  },
  {
    method: 'post',
    path: '/api/eval/kitchen',
    tag: 'Testing',
    summary: "Play the restaurant's next step on your own order",
    description: 'Only available when `EVAL_HOOKS_ENABLED=true`. The first call accepts the order and the second marks it ready.',
    roles: ['customer'],
    body: { schema: 'PlayKitchen', example: { order_id: RESTAURANT_ID } },
    success: { status: 200, schema: 'Order' },
    errors: { 404: ORDER_NOT_FOUND, 409: '`PAYMENT_REQUIRED`, `ILLEGAL_TRANSITION` or `ORDER_CHANGED`' },
  },
];

export function buildOpenApiDocument({ evalHooks }: { evalHooks: boolean }): StaticDocumentSpec['document'] {
  const paths: Record<string, Record<string, object>> = {};
  for (const operation of evalHooks ? [...EVAL_OPERATIONS, ...OPERATIONS] : OPERATIONS) {
    (paths[operation.path] ??= {})[operation.method] = describeOperation(operation);
  }
  const schemas = {
    ...convertAll(REQUESTS, 'input'),
    ...convertAll(RESPONSES, 'output'),
  };
  return {
    openapi: '3.1.0',
    info: {
      title: 'Tomato Dispatch',
      version: '1.0.0',
      description:
        'Food delivery backend. Get a token, press **Authorize**, and paste it in. Every error has the same shape: see the Error schema.',
    },
    paths,
    components: {
      schemas,
      securitySchemes: {
        bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
        queryToken: { type: 'apiKey', in: 'query', name: 'token' },
      },
    },
  } as StaticDocumentSpec['document'];
}

function describeOperation(operation: Operation): object {
  const { roles, params, query, headers, body, success } = operation;
  const errors: Record<number, string> = {};
  if (params || query || headers || body) errors[400] = '`VALIDATION_ERROR`';
  if (roles) {
    errors[401] = '`UNAUTHENTICATED`: missing or invalid token';
    errors[403] = '`FORBIDDEN`: not allowed for this account';
  }
  if (operation.rateLimit) {
    const { burst, perMinute } = RATE_LIMITS[operation.rateLimit];
    const per = roles ? 'user' : 'IP address';
    errors[429] = `\`RATE_LIMITED\`: up to ${burst} at once, then ${perMinute} a minute, per ${per}. Wait \`Retry-After\` seconds`;
  }
  Object.assign(errors, operation.errors);
  const who = roles && `**Who:** ${roles.length === ROLES.length ? 'any signed-in user' : roles.join(', ')}`;

  return {
    tags: [operation.tag],
    summary: operation.summary,
    description: [who, operation.description].filter(Boolean).join('\n\n'),
    ...(roles && {
      security: [{ bearer: [] }, ...(operation.tokenInQuery ? [{ queryToken: [] }] : [])],
      'x-roles': roles,
    }),
    parameters: [
      ...describeParameters('path', params),
      ...describeParameters('query', query),
      ...describeParameters('header', headers),
    ],
    ...(body && {
      requestBody: {
        required: true,
        content: { 'application/json': { schema: reference(body.schema), example: body.example } },
      },
    }),
    responses: {
      [success.status]: {
        description: 'Success',
        content: { [success.contentType ?? 'application/json']: { schema: reference(success.schema) } },
      },
      ...Object.fromEntries(
        Object.entries(errors).map(([status, description]) => [
          status,
          {
            description,
            ...(status === '429' && { headers: { 'Retry-After': { schema: { type: 'integer' } } } }),
            content: { 'application/json': { schema: reference(operation.errorSchema ?? 'Error') } },
          },
        ]),
      ),
    },
  };
}

function describeParameters(location: 'path' | 'query' | 'header', schema?: z.ZodObject) {
  if (!schema) return [];
  // Query values arrive as text and are converted, so the converted type is the useful one to show.
  const { properties = {}, required = [] } = convert(schema, 'output');
  return Object.entries(properties).map(([name, property]) => {
    const { description, ...rest } = property as z.core.JSONSchema.JSONSchema;
    const hasDefault = 'default' in rest;
    return { name, in: location, required: required.includes(name) && !hasDefault, description, schema: rest };
  });
}

const reference = (name: string) => ({ $ref: `#/components/schemas/${name}` });

function convertAll(schemas: Record<string, z.ZodType>, io: 'input' | 'output') {
  return Object.fromEntries(Object.entries(schemas).map(([name, schema]) => [name, convert(schema, io)]));
}

function convert(schema: z.ZodType, io: 'input' | 'output') {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, { io });
  return rest;
}
