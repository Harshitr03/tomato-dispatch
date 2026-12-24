import pg from 'pg';
import { logger } from '../common/logger.js';

export function createPool(connectionString: string, max = 20): pg.Pool {
  const pool = new pg.Pool({ connectionString, max, connectionTimeoutMillis: 5_000 });
  // Without a listener, an idle connection dropping would crash the process.
  pool.on('error', (error) => {
    logger.error('[Pool][onError] idle connection failed', { error });
  });
  return pool;
}
