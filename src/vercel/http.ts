import type { IncomingMessage, ServerResponse } from 'node:http';
import { buildApp } from '../app.js';
import { config, services } from './runtime.js';

const app = buildApp(services, { evalHooks: config.evalHooks, trustedProxies: true });

export default async function handler(request: IncomingMessage, response: ServerResponse): Promise<void> {
  await app.ready();
  app.server.emit('request', request, response);
}
