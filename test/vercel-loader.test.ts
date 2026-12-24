import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const run = promisify(execFile);
const { dependencies } = JSON.parse(await readFile('package.json', 'utf8')) as { dependencies: Record<string, string> };

// Vercel's loader refuses require() of an ES module, which plain Node allows.
it.each(Object.keys(dependencies))('%s loads under Vercel’s stricter module rules', async (name) => {
  const script = `await import(${JSON.stringify(name)}); process.exit()`;
  await expect(run(process.execPath, ['--no-require-module', '--input-type=module', '-e', script])).resolves.toBeDefined();
});
