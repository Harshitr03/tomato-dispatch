import { loadConfig } from '../common/config.js';
import { runMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';

const pool = createPool(loadConfig().databaseUrl);
try {
  await runMigrations(pool);
} finally {
  await pool.end();
}
