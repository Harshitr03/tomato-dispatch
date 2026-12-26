# Architecture

One codebase with clear modules, hosted either as Vercel functions (the live site) or as one always-on server. Postgres
holds everything that must be correct. Redis holds what is fast-changing and can be lost.

```mermaid
flowchart LR
  customer[Customer app]
  kitchen[Restaurant]
  rider[Rider]
  provider[Payment provider]

  subgraph Vercel
    api["Order API<br/>api/index.js"]
    track["Realtime gateway, SSE<br/>api/track.js"]
    worker["Dispatch worker<br/>api/dispatch.js"]
    queue[["Queue<br/>topic: dispatch"]]
  end

  pg[("Postgres<br/>orders, offers, payments")]
  redis[("Redis<br/>locations, pub/sub, rate limits")]
  ai["Cloudflare Workers AI"]

  customer -->|place order, ask support| api
  customer -->|follow order| track
  kitchen -->|ACCEPTED, READY| api
  rider -->|ping, accept offer, deliver| api
  provider -->|signed webhook| api

  api --> pg
  api -->|save ping, publish change| redis
  api -->|order is READY| queue
  api --> ai
  queue --> worker
  worker -->|nearest online riders| redis
  worker -->|create offer| pg
  worker -->|check again later| queue
  redis -->|order and rider changes| track
  track --> pg
```

On an always-on server (`src/server.ts`, or the `Dockerfile`), the same code runs in one process with BullMQ as the queue.

| Folder | Job |
|---|---|
| `src/controllers` | HTTP: read the request, check the role, send the response |
| `src/dtos` | Request and response shapes, which also generate the API docs |
| `src/services` | The rules |
| `src/repositories` | All SQL, and Redis for locations and rate limits |
| `src/queues`, `src/workers`, `src/vercel` | The two ways to host dispatch |
| `src/realtime` | Pub/sub and tracking streams |
| `src/ai` | The support model and its tools |

## An order from start to finish

```mermaid
sequenceDiagram
  participant C as Customer
  participant A as API
  participant Q as Queue
  participant W as Dispatch worker
  participant R as Rider
  C->>A: POST /api/orders (Idempotency-Key)
  A-->>C: PLACED
  Note over A: Signed webhook marks the order paid
  Note over A: Restaurant moves it to ACCEPTED, then READY
  A->>Q: order_id
  Note over A: The request ends here
  Q->>W: order_id
  W->>W: Offer to the nearest free rider, for 30 seconds
  R->>A: GET offers, then accept
  A-->>C: Tracking stream shows the rider and ETA
  R->>A: PICKED_UP, then DELIVERED
  A-->>C: Tracking stream ends
```

## Data model

```mermaid
erDiagram
  users ||--o| restaurants : "is a"
  users ||--o| riders : "is a"
  users ||--o{ orders : "places"
  restaurants ||--o{ menu_items : "serves"
  restaurants ||--o{ orders : "cooks"
  orders ||--|{ order_items : "contains"
  orders ||--o{ order_status_history : "records"
  orders ||--o{ payment_events : "is paid by"
  orders ||--o{ offers : "is offered in"
  riders ||--o{ offers : "receives"
  users |o--o{ orders : "delivers"

  users {
    uuid id PK
    text email UK
    text role
  }
  riders {
    uuid id PK
    int capacity
  }
  orders {
    uuid id PK
    uuid customer_id FK
    uuid restaurant_id FK
    uuid rider_id FK
    text status
    int total_paise
    text idempotency_key
    timestamptz paid_at
  }
  offers {
    uuid id PK
    uuid order_id FK
    uuid rider_id FK
    text status
    timestamptz expires_at
  }
  payment_events {
    text id PK
    uuid order_id FK
    int amount_paise
  }
```

Postgres enforces the rules that matter most, so a bug in the code cannot break them:

| Rule | Enforced by |
|---|---|
| One live offer per order | Partial unique index `offers_one_live_per_order` |
| The same idempotency key never makes two orders | Unique `(customer_id, idempotency_key)` |
| A payment event counts once | Primary key on the provider's event id |
| No order is accepted unpaid | Check constraint `orders_accepted_needs_payment` |
| No order is picked up without a rider | Check constraint `orders_picked_up_needs_rider` |

Money is stored as whole paise, so there is no rounding error.

Redis holds:

| Key | Holds |
|---|---|
| `riders:geo` | Latest position of each rider |
| `riders:last_seen` | Time of each rider's last ping |
| `order:<id>`, `rider:<id>` | Pub/sub channels for tracking; nothing is stored |
| `rate:*` | Rate limits, which expire on their own |

## How double assignment is prevented

Two workers may handle the same order at once, because queues can deliver a message twice. That is safe:

1. Offering and accepting both lock the order row, then the rider row, always in that order. Two attempts on one order
   take turns, and the fixed order avoids deadlocks.
2. After locking, they check again that the order is `READY`, has no rider and has no live offer.
3. The unique index refuses a second live offer even if that check were wrong.
4. A pending offer counts towards the rider's capacity, so accepting one can never put them over it.

`test/dispatch.test.ts` races these on purpose. A run of 300 orders and 100 riders over 2 minutes against the live site on
25 December 2026 delivered all 300, with none assigned twice.

## Batching

Dispatch asks a rider who is about to collect from the same kitchen first, when both drop-offs fit one route. The detour is
the shorter kitchen-to-customer leg plus the distance between customers, minus the longer leg, and may be at most 1 km.

This only changes who is asked first. The locks, the unique index and the capacity check above still decide who gets the
order, so a wrong guess here can cost time but never a double assignment.

The ETA does not yet add the time for the other stop.

## What happens when a rider accepts too late

The accept locks the order and rider, then compares `expires_at` with the database clock, so clocks that differ between
servers do not matter.

- **Too late:** 409 `OFFER_EXPIRED`. The order has gone, or is about to go, to the next rider. Riders who were offered this
  order least often come first, so the same rider is not asked again while others are free.
- **Just in time:** it wins. A worker looking for the next rider waits for the lock, then sees the order is taken.
- **Tapped twice:** the second accept succeeds again and changes nothing.

## How location writes scale

- A ping writes nothing to Postgres. It is three Redis commands in one round trip: last seen, position, and a publish.
- Each rider has one position, overwritten every time, so storage grows with riders and not with pings.
- 1,000 riders pinging every 5 seconds is 200 pings, or 600 simple commands, a second.
- Finding the nearest riders is one `GEOSEARCH`. The same script first removes riders silent for 60 seconds, so they
  cannot crowd out riders who are online.
- The next step for many cities is one pair of keys per city, which splits the load across Redis servers.

## Live tracking

A stream subscribes to its order and rider channels before reading the database, so no change slips between the two.
Pub/sub can lose messages, so each stream also re-reads everything every 15 seconds. Each server subscribes to a channel
once, however many people are watching.

The ETA adds the cooking time left, the rider's trip to the kitchen, a handover, and the trip to the customer. Trips use
straight-line distance × 1.4 at 5.5 m/s (about 20 km/h).

## AI support

The model never gets database access. It has two read-only tools, already tied to the one order the caller may see. Its
answer is then checked against that order: a status, number or cause that is not in the data rejects it, and a template
answers from the same data instead. Delay reasons are worked out by plain rules, not by the model.

## Trade-offs

| Choice | Gains | Costs |
|---|---|---|
| Postgres row locks for assignment, not a Redis lock | The lock and the data it protects commit together, and no lock can expire midway | Every offer and accept is a database transaction |
| One offer at a time, not to many riders at once | Simple, fair, and riders do not race each other | An ignored offer costs the customer 30 seconds |
| Redis for positions, with no history | Cheap, fast pings | No route replay. After a Redis loss, riders reappear at their next ping |
| SSE, not WebSocket | Plain HTTP, and browsers reconnect on their own | One direction only, which is all tracking needs |
| Offers fetched by polling | Matches the brief's test hook | A rider sees an offer only at their next request |
| Vercel functions, not an always-on server | Free, and scales by itself | Streams reconnect every 285 seconds, and nothing runs between requests |
| Straight-line ETA | No paid routing service | Ignores traffic and real roads |
| Rate limits let requests through when Redis is down | An outage does not stop orders | No limits during that outage |

## Known limits

- **A lost queue message costs time:** an always-on server sweeps for waiting orders every 2 seconds. On Vercel nothing runs
  between requests, so each waiting order records when its next check is due. Riders asking for offers trigger a look for checks
  more than 30 seconds late, at most every 10 seconds per server. If no rider asks, the order keeps waiting.
- **The free plans suit a demo, not 50,000 orders a day.** One rider pinging every 5 seconds uses about 2,200 Redis commands
  an hour, against Upstash's free 500,000 a month.
- **One region:** everything runs in Singapore. Vercel and Upstash offer Mumbai but Neon does not, and the functions need to
  sit next to the database.
- **Refunds:** a payment for a cancelled or already paid order is logged as needing a refund, but nothing sends one.
