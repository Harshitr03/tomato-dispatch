import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PaymentService } from '../services/payment.service.js';

export class PaymentController {
  private readonly paymentService: PaymentService;

  constructor(paymentService: PaymentService) {
    this.paymentService = paymentService;
  }

  registerRoutes(app: FastifyInstance): void {
    // Registered as its own scope so that only this route skips JSON parsing: the signature covers raw bytes.
    app.register(async (scope) => {
      scope.removeAllContentTypeParsers();
      scope.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, done) => done(null, body));
      scope.post('/api/payments/webhook', (request, reply) => this.webhook(request, reply));
    });
  }

  private async webhook(request: FastifyRequest, reply: FastifyReply) {
    const rawBody = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    const signature = String(request.headers['x-signature'] ?? '');
    return reply.send(await this.paymentService.handleWebhook(rawBody, signature));
  }
}
