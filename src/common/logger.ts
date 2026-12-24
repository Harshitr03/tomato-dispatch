import { AsyncLocalStorage } from 'node:async_hooks';

export const requestContext = new AsyncLocalStorage<{ request_id: string; user_id?: string; role?: string }>();

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 } as const;
type Level = Exclude<keyof typeof LEVELS, 'silent'>;

const threshold = LEVELS[(process.env.LOG_LEVEL ?? 'info') as keyof typeof LEVELS] ?? LEVELS.info;

function serialiseError(_key: string, value: unknown): unknown {
  if (!(value instanceof Error)) return value;
  return { name: value.name, message: value.message, stack: value.stack };
}

function write(level: Level, message: string, context: Record<string, unknown> = {}): void {
  if (LEVELS[level] < threshold) return;
  const base = { ts: new Date().toISOString(), level, message, ...requestContext.getStore() };
  let line: string;
  try {
    line = JSON.stringify({ ...context, ...base }, serialiseError);
  } catch {
    line = JSON.stringify({ ...base, context_unserialisable: true });
  }
  (level === 'error' ? process.stderr : process.stdout).write(line + '\n');
}

export const logger = {
  debug: (message: string, context?: Record<string, unknown>) => write('debug', message, context),
  info: (message: string, context?: Record<string, unknown>) => write('info', message, context),
  warn: (message: string, context?: Record<string, unknown>) => write('warn', message, context),
  error: (message: string, context?: Record<string, unknown>) => write('error', message, context),
};
