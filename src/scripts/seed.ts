import { loadConfig } from '../common/config.js';
import { logger } from '../common/logger.js';
import { toPaise } from '../common/money.js';
import { createPool } from '../db/pool.js';
import { seedDemoAccounts } from './demo-accounts.js';
import { DEMO_RESTAURANTS } from './demo-restaurants.js';

const config = loadConfig();
const pool = createPool(config.databaseUrl);
try {
  for (const { id, name, lat, lng, menu } of DEMO_RESTAURANTS) {
    await pool.query(`INSERT INTO users (id, role) VALUES ($1, 'restaurant') ON CONFLICT (id) DO NOTHING`, [id]);
    await pool.query(
      `INSERT INTO restaurants (id, name, lat, lng) VALUES ($1, $2, $3, $4)
       ON CONFLICT (id) DO UPDATE SET name = $2, lat = $3, lng = $4`,
      [id, name, lat, lng],
    );
    for (const [line, [dish, description, isVeg, rupees]] of menu.entries()) {
      await pool.query(
        `INSERT INTO menu_items (restaurant_id, line_no, name, description, is_veg, price_paise)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (restaurant_id, name)
         DO UPDATE SET line_no = $2, description = $4, is_veg = $5, price_paise = $6`,
        [id, line, dish, description, isVeg, toPaise(rupees)],
      );
    }
  }
  await seedDemoAccounts(pool, config.evalHooks);
  logger.info('[Seed][run] demo data ready', {
    restaurant_count: DEMO_RESTAURANTS.length,
    demo_logins: config.evalHooks,
  });
} finally {
  await pool.end();
}
