import { attachDatabasePool } from '@vercel/functions';
import { send } from '@vercel/queue';
import { VercelDispatchQueue } from '../queues/vercel-dispatch.queue.js';
import { createRuntime } from '../runtime.js';

// Vercel stops a function at 300 seconds, so streams end just before that.
const MAX_STREAM_MS = 285_000;
// Vercel may run many copies at once, and they share the database's connections.
const POOL_SIZE = 5;

export const { config, pool, redis, services } = createRuntime({
  createDispatchQueue: () => new VercelDispatchQueue(send),
  hasSweeper: false,
  maxStreamMs: MAX_STREAM_MS,
  poolSize: POOL_SIZE,
});
attachDatabasePool(pool);
