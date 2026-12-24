import { randomUUID } from 'node:crypto';
import { loadConfig } from '../common/config.js';
import { signWebhook } from '../common/webhook-signature.js';
import { PAYMENT_SUCCEEDED } from '../dtos/payment.dto.js';

const [orderId, amount] = process.argv.slice(2);
if (!orderId || !amount) {
  console.error('Usage: npm run pay -- <order_id> <amount>');
  process.exit(1);
}

const config = loadConfig();
const body = JSON.stringify({
  id: `evt_${randomUUID()}`,
  type: PAYMENT_SUCCEEDED,
  data: { order_id: orderId, amount: Number(amount) },
});
const response = await fetch(`http://localhost:${config.port}/api/payments/webhook`, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    'x-signature': signWebhook(config.webhookSecret, Buffer.from(body), Math.floor(Date.now() / 1000)),
  },
  body,
});
console.log(response.status, await response.text());
process.exitCode = response.ok ? 0 : 1;
