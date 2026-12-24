import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AuthUser, TokenService } from '../services/token.service.js';
import { AppError } from './errors.js';
import { requestContext } from './logger.js';
import type { Role } from './roles.js';

declare module 'fastify' {
  interface FastifyRequest {
    user: AuthUser | null;
  }
}

export class AuthGuard {
  private readonly tokens: TokenService;

  constructor(tokens: TokenService) {
    this.tokens = tokens;
  }

  allow(...roles: Role[]) {
    return this.check(roles, bearerToken);
  }

  /** For SSE only: browsers cannot set headers on an EventSource. */
  allowWithQueryToken(...roles: Role[]) {
    return this.check(roles, (request) => {
      const { token } = request.query as { token?: unknown };
      return bearerToken(request) ?? (typeof token === 'string' ? token : undefined);
    });
  }

  private check(roles: Role[], readToken: (request: FastifyRequest) => string | undefined) {
    return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
      const token = readToken(request);
      const user = token ? await this.tokens.verify(token) : null;
      if (!user) {
        reply.header('www-authenticate', 'Bearer');
        throw new AppError(401, 'UNAUTHENTICATED', 'A valid bearer token is required');
      }

      request.user = user;
      const context = requestContext.getStore();
      if (context) Object.assign(context, { user_id: user.id, role: user.role });

      if (!roles.includes(user.role)) {
        throw new AppError(403, 'FORBIDDEN', `Role '${user.role}' cannot do this`);
      }
    };
  }
}

function bearerToken(request: FastifyRequest): string | undefined {
  return /^Bearer (\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
}

export function currentUser(request: FastifyRequest): AuthUser {
  if (!request.user) throw new Error('Route is missing an AuthGuard');
  return request.user;
}
