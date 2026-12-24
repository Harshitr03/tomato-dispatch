import { writeFile } from 'node:fs/promises';
import { cutOut } from './cut-out.mjs';
import { DISHES } from './dishes.mjs';

const MODEL = '@cf/black-forest-labs/flux-2-klein-4b';
const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = process.env;

const describe = (dish) =>
  `Professional food photograph taken from directly overhead, exactly top-down 90 degree angle, flat lay. ${dish}. ` +
  'The round dish is a perfect circle, centered, fully visible, filling three quarters of the frame. ' +
  'Nothing else on the plain seamless solid medium grey background. Soft natural window light from the top left, ' +
  'realistic textures, appetizing, sharp focus, high detail. No text, no cutlery, no hands.';

async function photograph({ photo, seed }) {
  const form = new FormData();
  for (const [name, value] of Object.entries({ prompt: describe(photo), width: 1024, height: 1024, seed })) form.append(name, String(value));
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${MODEL}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: form,
  });
  const body = await response.json().catch(() => null);
  if (!body?.result?.image) throw new Error(`Workers AI answered ${response.status}: ${body?.errors?.[0]?.message ?? 'no image'}`);
  return Buffer.from(body.result.image, 'base64');
}

const names = process.argv.slice(2);
const unknown = names.filter((name) => !DISHES[name]);
if (names.length === 0 || unknown.length > 0) {
  console.error(`Name the dishes to photograph, spelled as in web/art/dishes.mjs. ${unknown.length > 0 ? `Not found: ${unknown.join(', ')}` : ''}`);
  process.exit(1);
}
if (!account || !token) {
  console.error('Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in .env first.');
  process.exit(1);
}
for (const name of names) {
  const picture = await cutOut(await photograph(DISHES[name]));
  await writeFile(new URL(`../src/assets/dishes/${name.toLowerCase().replaceAll(' ', '-')}.webp`, import.meta.url), picture);
  console.log(`${name}: done`);
}
