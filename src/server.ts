import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
import { logger } from './common/logger.js';
import { BullDispatchQueue } from './queues/bull-dispatch.queue.js';
import { createRuntime } from './runtime.js';
import { startDispatchWorker } from './workers/dispatch.worker.js';

const SWEEP_EVERY_MS = 2_000;
const RESCHEDULE_EVERY_MS = 10_000;

const { config, pool, redis, services } = createRuntime({
  createDispatchQueue: (connection) => new BullDispatchQueue(connection),
  hasSweeper: true,
});
const webRoot = fileURLToPath(new URL('../web/dist', import.meta.url));
const hasWebApp = existsSync(webRoot);
const app = buildApp(services, {
  evalHooks: config.evalHooks,
  trustedProxies: config.trustedProxies,
  webRoot: hasWebApp ? webRoot : undefined,
});
const worker = await startDispatchWorker({
  service: services.dispatchService,
  redisUrl: config.redisUrl,
  sweepEveryMs: SWEEP_EVERY_MS,
  rescheduleEveryMs: RESCHEDULE_EVERY_MS,
});

await app.listen({ port: config.port, host: '0.0.0.0' });
logger.info('[Server][start] listening', {
  port: config.port,
  eval_hooks: config.evalHooks,
  behind_proxy: config.trustedProxies !== undefined,
  web_app: hasWebApp,
  ai_support: config.workersAi !== null,
});

async function shutdown(signal: string) {
  logger.info('[Server][shutdown] stopping', { signal });
  await app.close();
  await worker.close();
  await services.close();
  await pool.end();
  await redis.quit();
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
