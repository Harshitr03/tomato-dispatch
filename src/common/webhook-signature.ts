import { createHmac, timingSafeEqual } from 'node:crypto';

const TOLERANCE_SECONDS = 300;

function digest(secret: string, timestamp: string, rawBody: Buffer): Buffer {
  return createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest();
}

export function signWebhook(secret: string, rawBody: Buffer, nowSeconds: number): string {
  const timestamp = String(nowSeconds);
  return `t=${timestamp},v1=${digest(secret, timestamp, rawBody).toString('hex')}`;
}

export function isValidWebhookSignature(
  secret: string,
  rawBody: Buffer,
  header: string,
  nowSeconds: number,
): boolean {
  const match = /^t=(\d{1,12}),\s*v1=([0-9a-f]{64})$/i.exec(header);
  if (!match) return false;
  const [, timestamp = '', signature = ''] = match;

  if (!timingSafeEqual(digest(secret, timestamp, rawBody), Buffer.from(signature, 'hex'))) return false;
  return Math.abs(nowSeconds - Number(timestamp)) <= TOLERANCE_SECONDS;
}
