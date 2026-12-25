import { randomUUID } from 'node:crypto';
import fastifyStatic from '@fastify/static';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyInstance } from 'fastify';
import { AppError, errorHandler } from './common/errors.js';
import { logger, requestContext } from './common/logger.js';
import { AuthController } from './controllers/auth.controller.js';
import { EvalController } from './controllers/eval.controller.js';
import { HealthController } from './controllers/health.controller.js';
import { OfferController } from './controllers/offer.controller.js';
import { OrderController } from './controllers/order.controller.js';
import { PaymentController } from './controllers/payment.controller.js';
import { RestaurantController } from './controllers/restaurant.controller.js';
import { RiderController } from './controllers/rider.controller.js';
import { SupportController } from './controllers/support.controller.js';
import { TrackingController } from './controllers/tracking.controller.js';
import { buildOpenApiDocument } from './docs/openapi.js';
import type { Services } from './services.js';

const SAFE_REQUEST_ID = /^[\w-]{1,64}$/;

export interface AppOptions {
  evalHooks: boolean;
  /** Address ranges whose x-forwarded-for header is believed, or true where the host always overwrites that header. */
  trustedProxies?: string | true;
  /** Folder of the built web app. Leave out to serve the API only. */
  webRoot?: string;
}

export function buildApp(services: Services, { evalHooks, trustedProxies, webRoot }: AppOptions): FastifyInstance {
  const app = Fastify({
    trustProxy: trustedProxies ?? false,
    genReqId: (req) => {
      const inbound = req.headers['x-request-id'];
      return typeof inbound === 'string' && SAFE_REQUEST_ID.test(inbound) ? inbound : randomUUID();
    },
  });

  app.decorateRequest('user', null);
  app.addHook('onRequest', (request, reply, done) => {
    reply.header('x-request-id', request.id);
    requestContext.run({ request_id: request.id }, done);
  });
  app.addHook('onResponse', async (request, reply) => {
    // The host asks every few seconds, which would bury real requests.
    const level = request.url === '/health' && reply.statusCode < 400 ? 'debug' : 'info';
    logger[level]('[App][onResponse] request completed', {
      request_id: request.id,
      method: request.method,
      path: request.url.split('?')[0],
      status: reply.statusCode,
      duration_ms: Math.round(reply.elapsedTime),
      user_id: request.user?.id,
      role: request.user?.role,
    });
  });
  // Many clients send a JSON content type on a POST with no body, which Fastify rejects by default.
  const parseJson = app.getDefaultJsonParser('error', 'error');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    if (body === '') return done(null, undefined);
    return parseJson(request, body as string, done);
  });
  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler((request, reply) => {
    const wantsPage = request.method === 'GET' && request.headers.accept?.includes('text/html');
    if (webRoot && wantsPage && !request.url.startsWith('/api/')) {
      return reply.header('cache-control', 'no-cache').sendFile('index.html', { cacheControl: false });
    }
    throw new AppError(404, 'ROUTE_NOT_FOUND', 'Route not found');
  });

  app.register(swagger, {
    mode: 'static',
    specification: { document: buildOpenApiDocument({ evalHooks }) },
  });
  app.register(swaggerUi, { routePrefix: '/docs' });

  if (webRoot) {
    app.register(fastifyStatic, {
      root: webRoot,
      cacheControl: false,
      setHeaders: (reply, path) => {
        // Vite puts a content hash in every name under assets/, so those files never change.
        const isHashed = path.includes('/assets/');
        reply.header('cache-control', isHashed ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
  }

  new HealthController(services.healthService).registerRoutes(app);
  new AuthController(services.authService, services.rateLimit).registerRoutes(app);
  new OrderController(services.orderService, services.guard, services.rateLimit).registerRoutes(app);
  new RestaurantController(services.restaurantService, services.rateLimit).registerRoutes(app);
  new PaymentController(services.paymentService).registerRoutes(app);
  new RiderController(services.riderService, services.guard, services.rateLimit).registerRoutes(app);
  new OfferController(services.offerService, services.guard).registerRoutes(app);
  new TrackingController(services.trackingService, services.guard).registerRoutes(app);
  new SupportController(services.supportService, services.guard, services.rateLimit).registerRoutes(app);
  if (evalHooks) new EvalController(services.evalService, services.guard).registerRoutes(app);

  return app;
}
