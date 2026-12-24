import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { logger } from './logger.js';

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

function describe(error: FastifyError | AppError | ZodError) {
  if (error instanceof ZodError) {
    const details = error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
    return { status: 400, code: 'VALIDATION_ERROR', message: 'Request is invalid', details };
  }
  const status = error.statusCode ?? 500;
  if (status >= 500) {
    return { status, code: 'INTERNAL_ERROR', message: 'Something went wrong', details: [] };
  }
  const code = error instanceof AppError ? error.code : 'BAD_REQUEST';
  return { status, code, message: error.message, details: [] };
}

export function errorHandler(
  error: FastifyError | AppError | ZodError,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  const { status, code, message, details } = describe(error);
  if (status >= 500) {
    logger.error('[ErrorHandler][errorHandler] request failed', { status, error });
  } else {
    logger.warn('[ErrorHandler][errorHandler] request rejected', { status, code });
  }
  return reply.status(status).send({ error: { code, message, details, request_id: request.id } });
}
