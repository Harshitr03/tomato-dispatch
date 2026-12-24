import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { RateLimitGuard } from '../common/rate-limit.guard.js';
import { loginSchema, registerSchema } from '../dtos/auth.dto.js';
import type { AuthService } from '../services/auth.service.js';

export class AuthController {
  private readonly authService: AuthService;
  private readonly rateLimit: RateLimitGuard;

  constructor(authService: AuthService, rateLimit: RateLimitGuard) {
    this.authService = authService;
    this.rateLimit = rateLimit;
  }

  registerRoutes(app: FastifyInstance): void {
    app.post(
      '/api/auth/register',
      { onRequest: this.rateLimit.perAddress('register') },
      (request, reply) => this.register(request, reply),
    );
    app.post('/api/auth/login', { onRequest: this.rateLimit.perAddress('login') }, (request, reply) =>
      this.login(request, reply),
    );
  }

  private async register(request: FastifyRequest, reply: FastifyReply) {
    const dto = registerSchema.parse(request.body);
    return reply.status(201).send(await this.authService.register(dto));
  }

  private async login(request: FastifyRequest, reply: FastifyReply) {
    const dto = loginSchema.parse(request.body);
    return reply.send(await this.authService.login(dto));
  }
}
