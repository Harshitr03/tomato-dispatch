# Tomato Dispatch

A food delivery backend that gives each ready order to the nearest free rider and lets the customer follow it live, with a
customer app on top.

- **Live site:** <https://tomato-dispatch-jet.vercel.app>
- **API docs:** <https://tomato-dispatch-jet.vercel.app/docs>
- **How it works and why:** [ARCHITECTURE.md](ARCHITECTURE.md)

## Feature status

| Feature | Status |
|---|---|
| M1 Accounts, roles, validation, one error format | Done |
| M2 Order statuses and idempotent ordering | Done |
| M3 Rider locations, offline after 60 seconds | Done |
| M4 Dispatch with 30-second offers | Done |
| M5 Live tracking with ETA | Done |
| M6 Signed payment webhook | Done |
| M7 AI support and delay reasons | Done |
| G1 Tests for dispatch races | Done, in `test/dispatch.test.ts` |
| G2 Simulator | Done, `npm run simulate` |
| Bonus: rate limiting | Done |
| Bonus: batching two orders on one route | Done |
| Bonus: surge-aware assignment | Not built |
| Customer app | Done |
| Rider screen, with a simulated customer and kitchen | Done, at `/ride` |
| Simulated kitchen and rider on the order page | Done |
| Restaurant screen | Not built. Use the API |

## Test logins

The password for all three is `tomato-demo-2026`.

| Role | Email | Use it in |
|---|---|---|
| Customer | `customer@tomato.example` | The app, or the API |
| Restaurant, Cubbon Tandoor | `restaurant@tomato.example` | The API |
| Rider | `rider@tomato.example` | The API |

For the API, open `/docs`, send `POST /api/auth/login`, then paste the token under **Authorize**. Anyone can use these
accounts, so do not put anything private in them. They work only while `EVAL_HOOKS_ENABLED=true`: `npm run db:seed` creates
them, and running it with the hooks off locks them. There is no public admin login, because an admin can cancel other people's orders.

## Setup

Needs Node 26 and Docker.

```bash
npm install
cp .env.example .env
echo "JWT_SECRET=$(openssl rand -hex 32)" >> .env
npm run db:up
npm run db:migrate
npm run db:seed
npm run build
npm run dev
```

Then open <http://localhost:3000> for the customer app, or <http://localhost:3000/docs> for interactive API docs. The raw OpenAPI document is at `/docs/json`.

Register a customer and keep the token:

```bash
TOKEN=$(curl -s localhost:3000/api/auth/register -H 'content-type: application/json' \
  -d '{ "role": "customer", "email": "me@example.com", "password": "correct-horse" }' \
  | node -p 'JSON.parse(require("fs").readFileSync(0)).token')
```

Place an order at the seeded restaurant:

```bash
curl -s localhost:3000/api/orders -H 'content-type: application/json' \
  -H "authorization: Bearer $TOKEN" \
  -H 'idempotency-key: my-first-order' -d '{
  "restaurant_id": "11111111-1111-4111-8111-111111111111",
  "items": [{ "name": "Paneer Tikka", "quantity": 2, "price": 249.5 }],
  "dropoff": { "lat": 12.98, "lng": 77.6 }
}'
```

Repeat the same command and you get the same order back, with an `idempotent-replayed: true` header.
Change the body but keep the key and you get a 422.

A restaurant with a menu only accepts its own dishes at its own prices; anything else is a 422 `MENU_CHANGED`. Restaurants
without one, such as those from `/api/eval/actors`, accept any items.

## Customer app

`web/` is a React app: browse the kitchens, fill a basket, then sign in to order, pay, and
follow the rider live. The server serves the built files from `web/dist`, so the app and the API share one address.

Nobody works at the demo kitchens, so both sides can be tried alone. Each simulation runs in the browser tab and stops if the
tab is closed, but dispatch, offers and tracking are the real ones.

- **As a customer:** after paying, press **Simulate the kitchen and rider** and watch the order reach the door in about a minute.
- **As a rider:** open `/ride` and go online. A made-up customer orders, a kitchen cooks, and you get a real 30-second offer to
  accept or miss. Missing three in a row takes you offline.

The kitchen's part on the order page is `POST /api/eval/kitchen`, which moves your own paid order one step. Both simulations
need `EVAL_HOOKS_ENABLED=true`.

To have a script serve every paid order instead, run this while your local server is up:

```bash
npm run demo
```

It accepts, cooks and delivers every paid order from the four seeded kitchens in about a minute and a half. The Pay button
and this script both need `EVAL_HOOKS_ENABLED=true`: Pay calls `POST /api/eval/payments`, which signs a payment event on the
server and runs it through the webhook code.

To work on the app with instant reloads, run `npm run web` next to `npm run dev` and open the address it prints.

The dish pictures are AI-generated with Workers AI (FLUX.2 klein), then cut out of their background. To add or redo one,
describe it in `web/art/dishes.mjs` under its exact menu name and run this with the Cloudflare values set in `.env`:

```bash
npm run images -- "Paneer Tikka"
```

Change its `seed` for a different attempt, then run `npm run build`. A dish without a picture shows an empty plate.

For Google Maps, put a key in `.env` as `VITE_GOOGLE_MAPS_API_KEY` and run `npm run build` again. Without a key, or if Google
refuses it, the app draws a plain map with true distances.

## Order status

`GET /api/orders/:id` returns an order to its customer, restaurant, assigned rider, or an admin.
`POST /api/orders/:id/status` with `{ "status": "..." }` moves it:

| Move | Who |
|---|---|
| PLACED → ACCEPTED → READY | Its restaurant |
| READY → PICKED_UP → DELIVERED | Its assigned rider |
| PLACED → CANCELLED | Its customer, its restaurant, or an admin |
| ACCEPTED → CANCELLED | Its restaurant or an admin |
| READY → CANCELLED | An admin |

An illegal move is a 409, a legal move by the wrong role is a 403, and someone else's order is a 404.

`GET /api/orders` lists a customer's orders, a restaurant's incoming ones, or a rider's assigned ones, newest first. Filter
with `status`, which can be repeated, and page with `limit` (up to 100) and `cursor`:

```bash
curl -s "localhost:3000/api/orders?status=PLACED&status=ACCEPTED&limit=20" -H "authorization: Bearer $TOKEN"
```

## Payments

`POST /api/payments/webhook` receives `payment.succeeded` events signed with `PAYMENT_WEBHOOK_SECRET`:
`X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`. `amount` is in rupees and must equal
the order's `total`. A restaurant cannot accept an order until it is paid.

| Webhook | Response |
|---|---|
| Valid | 200 `duplicate: false` |
| Event id already processed | 200 `duplicate: true`, nothing changes |
| Forged, or signed more than 5 minutes ago | 401 |
| Wrong amount | 422 |
| Unknown order | 404 |

To play the provider against your local server:

```bash
npm run pay -- <order_id> <amount>
```

## Rider locations

Riders send `POST /api/riders/:id/location` with `{ "lat", "lng" }` every 5 seconds. Redis keeps only the latest
position, and a rider silent for 60 seconds is offline until the next ping.

Admins can list online riders, nearest first:
`GET /api/riders/nearby?lat=12.97&lng=77.59&radius_m=5000&limit=10`.

## Dispatch

When an order becomes `READY`, a queue consumer (a BullMQ worker, or a function on Vercel) offers it to the nearest online rider within `DISPATCH_RADIUS_M`
(5 km by default) who has a free slot. The rider has 30 seconds.

- `GET /api/riders/:id/offers` lists the rider's open offers.
- `POST /api/riders/:id/offers/:offerId/accept` assigns the order. Accepting late returns 409 `OFFER_EXPIRED`, and the
  order goes to the next rider.

Orders on one route go together. If a rider still has to collect from the same kitchen, and taking this order too adds at
most 1 km (in a straight line) to their trip, they are asked before nearer riders. If they let the offer expire, the next rider is asked as usual.

How it stays correct under load:

- A unique index allows one live offer per order.
- Offering and accepting both lock the order, then the rider, and compare times using the database clock.
- Open offers count towards a rider's capacity.
- On an always-on server, a sweep every 2 seconds re-queues waiting orders, so a lost job delays an order but never
  strands it.
- On Vercel nothing runs between requests, so each waiting order queues its own next check: when its offer ends, or while
  no rider is free, after 2 seconds at first and then a tenth of the time it has waited. If that check is
  more than 30 seconds overdue, the message was lost, and the next rider to ask for offers causes it to be queued again.

With the server running, simulate a rush (needs `EVAL_HOOKS_ENABLED=true`):

```bash
npm run simulate -- --orders 200 --riders 100 --seconds 60
```

`POST /api/eval/actors` creates test accounts and returns their tokens without a login. Leave `EVAL_HOOKS_ENABLED`
off anywhere real.

## Live tracking

`GET /api/orders/:id/track` is a Server-Sent Events stream, open to anyone who can view the order. Send the token as a
bearer header, or as `?token=` from a browser `EventSource`, which cannot set headers.

```
data: {"type":"location","order_id":"...","status":"PICKED_UP","rider":{"id":"...","lat":12.98,"lng":77.59},"eta_seconds":412,"at":"..."}
```

- `type` is `snapshot` (on connect, then every 15 seconds), `status` or `location`. Every message carries the full
  state, so a client can simply replace what it shows.
- `rider` is null until one is assigned. `lat` and `lng` are null if the rider has gone silent.
- `eta_seconds` is an estimate from remaining distance and cooking time, not live traffic.
- The stream ends after `DELIVERED` or `CANCELLED`. `EventSource` reconnects by default, so call `close()` then.
- On Vercel it also ends after 285 seconds, because functions there stop at 300. Reconnect to carry on.

## Support

`POST /api/support/ask` with `{ "question": "Why is it late?", "order_id": "..." }` answers from the order's real data.
A customer can leave out `order_id` to ask about their newest active order.

The model (Cloudflare Workers AI) gets two read-only tools, `get_order_status` and `get_delay_report`. Neither takes an
order id, so the model can only read the order the caller was already allowed to see. Its answer is rejected if it used no
tool, if it mentions a status, number or cause that is not in the data, or if the order changed while it was writing.

If the answer is rejected, or Workers AI is slow, down or out of quota, a template answers from the same data. `source`
in the response is `ai` or `template`.

To turn AI on, open Workers AI in the Cloudflare dashboard, choose "Use REST API", and put the account id and token in
`.env` as `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`. Without them, every answer comes from the template.

### Delay reasons

An order is late when it is 5 or more minutes behind a normal delivery, counted from payment. The main reason is the
stage furthest over its normal time:

| Reason | Normal time |
|---|---|
| `RESTAURANT_SLOW_TO_ACCEPT` | 5 min |
| `KITCHEN_SLOW` | 15 min |
| `NO_RIDER_AVAILABLE`, or `RIDERS_NOT_ACCEPTING` if riders let offers expire | 2 min |
| `RIDER_SLOW_TO_PICKUP` | 7 min |
| `RIDER_SLOW_ON_ROAD` | Distance at 20 km/h |
| `RIDER_OFFLINE` | Replaces the two above while the rider is silent |
| `RIDER_FAR_AWAY` | No stage is over yet, but the rider is too far away to be on time |

Admins see every late active order, worst first, with a count per main reason: `GET /api/support/delays?limit=50`.

## Rate limits

Over a limit, the API answers 429 `RATE_LIMITED` with a `Retry-After` header in seconds.

| Action | At once | Then per minute | Counted per |
|---|---|---|---|
| Register | 30 | 30 | IP address |
| Log in | 20 | 20 | IP address |
| Browse restaurants and menus | 120 | 240 | IP address, on each server |
| Place an order | 300 | 150 | User |
| Send a rider location | 20 | 120 | User, on each server |
| Ask support | 10 | 10 | User |

AI wording has its own allowance: 20 answers at once, then 20 a day per user. Beyond that, support still answers, from the
template. Other routes, including the payment webhook, are not limited.

Each limit is a token bucket in Redis, checked and updated by one script, so it holds across several servers. The rider
location and browsing limits are kept in each server's memory instead, because checking them in Redis would cost more than the
work they protect. If Redis is down, requests are let through and the failure is logged. The numbers live in `src/common/rate-limits.ts`.

Behind a proxy, set `TRUSTED_PROXIES` to the address ranges it connects from. Otherwise every visitor appears to have the
proxy's address and they all share one login limit.

To see a limit work, on a server with `EVAL_HOOKS_ENABLED=true`:

```bash
RIDER=$(curl -s localhost:3000/api/eval/actors -H 'content-type: application/json' \
  -d '{ "riders": 1, "restaurants": 0, "customers": 0, "near": { "lat": 12.97, "lng": 77.59 } }')
ID=$(node -p 'JSON.parse(process.argv[1]).riders[0].id' "$RIDER")
TOKEN=$(node -p 'JSON.parse(process.argv[1]).riders[0].token' "$RIDER")
seq 40 | xargs -P 10 -I{} curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/api/riders/$ID/location \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{ "lat": 12.97, "lng": 77.59 }' | sort | uniq -c
```

## Deploy

`vercel.json` runs everything on [Vercel](https://vercel.com)'s free plan, with Postgres from Neon and Redis from Upstash:

| File | Runs |
|---|---|
| `web/dist` | The customer app, as static files |
| `api/index.js` | The API and `/docs` |
| `api/track.js` | Live tracking, on its own so it can run for 300 seconds |
| `api/dispatch.js` | Dispatch, called by Vercel Queues and by nobody else |

1. Push this folder to a GitHub repository and import it in Vercel. The first build fails until steps 2 and 3 are done.
2. In the project's Storage tab, add Neon and Upstash Redis, both in Singapore to match `vercel.json`.
3. In Settings > Environment Variables, check that `DATABASE_URL` and `REDIS_URL` exist (`REDIS_URL` must start with
   `rediss://`), and add `JWT_SECRET` (from `openssl rand -hex 32`), `PAYMENT_WEBHOOK_SECRET` and `EVAL_HOOKS_ENABLED=true`.
   The Cloudflare and Google Maps values are optional.
4. Redeploy. Each production build applies new migrations and refreshes the demo kitchens and logins.
5. Check it from your computer:

```bash
PAYMENT_WEBHOOK_SECRET=whsec_aiopen_r2_test npx tsx src/scripts/simulate.ts --url https://YOUR-APP.vercel.app --orders 50 --riders 20 --seconds 20
```

The free limits are monthly: 1 million requests on Vercel, which pauses the site for 30 days when they run out, and
500,000 commands on Upstash. A 300-order simulation uses about 14,000 requests and 9,000 commands, so do not leave one running.

`EVAL_HOOKS_ENABLED=true` lets anyone create test accounts and mark their own orders as paid. After grading, set it to `false` and
redeploy, which also locks the test logins.

`GET /health` returns 503 when Postgres is down, and 200 with `degraded` when only Redis is, because orders can still be
placed then. The `Dockerfile` runs the same app as one always-on server, for any host that takes containers.

## Accounts

`POST /api/auth/register` accepts the roles `customer`, `rider` and `restaurant` (which also needs `name` and
`location`). `POST /api/auth/login` returns a new token. Tokens last 24 hours.

Admins cannot register. Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` (12+ characters) and run `npm run admin:create`.

`npm test` runs against a separate `tomato_test` database.

## AI usage log

Claude (Opus, through Claude Code) was the implementor and I was the orchestrator: I described the architecture, chose what to
build and in what order, and reviewed the code.

| Area | Claude implemented | I directed |
|---|---|---|
| Architecture | Wrote the code | Controllers, DTOs, services and repositories, built one feature at a time |
| Backend features | Wrote the code and tests | The order they were built in |
| AI support | Wrote the tools and the answer checks | Cloudflare Workers AI over Gemini |
| Rider screen and simulations | Wrote the screens and the test-only kitchen step | Asked for both sides to be testable by one person |
| Customer app | Wrote the screens and styles | A real app feel, realistic pictures, Google Maps, and browsing without signing in |
| Food pictures | FLUX.2 klein on Workers AI made them, from prompts Claude wrote | Photos in place of the first drawn versions |
| Deployment | Moved dispatch to Vercel Queues and fixed the failed start | Vercel over Render, and I set up the hosting |
| Documents | Wrote this README and `ARCHITECTURE.md` | |

AI also runs in the product: Workers AI words the support answers, which are checked against the order's real data.

## Layers

`web` is the customer app. On the server, `controllers` (HTTP) → `services` (rules) → `repositories` (SQL). `dtos` define request and response shapes,
and `src/docs/openapi.ts` turns them into the API docs. `test/docs.test.ts` fails if a route is missing from the docs. `src/server.ts` starts the
always-on server and `src/vercel` holds the entry points for Vercel; both get their services from `src/runtime.ts`.
