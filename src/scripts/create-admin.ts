import { z } from 'zod';
import { loadConfig } from '../common/config.js';
import { logger } from '../common/logger.js';
import { hashPassword } from '../common/password.js';
import { createPool } from '../db/pool.js';
import { loginSchema } from '../dtos/auth.dto.js';
import { UserRepository } from '../repositories/user.repository.js';

const { email, password } = loginSchema
  .extend({ password: z.string().min(12).max(128) })
  .parse({ email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD });

const pool = createPool(loadConfig().databaseUrl);
try {
  const passwordHash = await hashPassword(password);
  const admin = await new UserRepository(pool).create({ email, passwordHash, role: 'admin' });
  if (admin) {
    logger.info('[CreateAdmin][run] admin created', { user_id: admin.id });
  } else {
    logger.error('[CreateAdmin][run] email is already registered');
    process.exitCode = 1;
  }
} finally {
  await pool.end();
}
