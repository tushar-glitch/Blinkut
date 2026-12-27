# Architecture

How the Blinkut flash-sale backend is put together, what each part owns, and the trade-offs behind it. The [README](README.md) has the API details, operations and load-test results.

## Services and boundaries

```mermaid
flowchart LR
  buyer([Buyers / k6]) --> caddy[Caddy gateway]
  provider[Mock payment provider]

  subgraph services[Services]
    catalog[Catalog<br/>read model + cache]
    inventory[Inventory<br/>reservations, source of truth]
    checkout[Checkout<br/>orders + payment saga]
    notification[Notification worker]
  end

  caddy -- "GET /api/stores, /api/products" --> catalog
  caddy -- "POST /api/cart/reserve, /api/eval" --> inventory
  caddy -- "POST /api/checkout, GET /api/orders, webhook" --> checkout

  inventory -- "rate limit + waiting room" --- redis[(Redis)]
  catalog -- "per-store cache" --- redis
  inventory --- pgInv[(Postgres<br/>inventory + outbox)]
  checkout --- pgChk[(Postgres<br/>checkout + outbox)]
  catalog --- pgCat[(Postgres<br/>catalog)]

  checkout -- "hold (sync, internal)" --> inventory
  checkout -- "create payment" --> provider
  provider -- "signed webhook" --> caddy

  pgInv -. "outbox relay" .-> invTopic{{inventory.events.v1<br/>key store:product}}
  pgChk -. "outbox relay" .-> ordTopic{{checkout.orders.v1<br/>key orderId}}
  invTopic -.-> catalog
  ordTopic -. "confirm / release" .-> inventory
  ordTopic -.-> notification

  prom[Prometheus + Grafana] -. scrape .-> services
  mcp[Ops copilot MCP] -. "read-only" .-> pgInv & pgChk & prom
```

Solid lines are synchronous calls; dotted lines are asynchronous (events, scrapes).

| Service          | Owns                                                                                       | Talks to                                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| **inventory**    | Stock per store and product, reservations (TTL, hold, confirm, release), its outbox        | Postgres `inventory`, Redis (rate limit), catalog (store lookup for nearest-store fulfilment); consumes `checkout.orders.v1` |
| **checkout**     | Orders, idempotency keys, the payment saga, processed webhooks, its outbox                 | Postgres `checkout`, inventory (sync hold), payment provider                                                                 |
| **catalog**      | The read model of stock per store, store locations, the Redis cache                        | Postgres `catalog`, Redis; consumes `inventory.events.v1`                                                                    |
| **notification** | Delivery records (one per order event)                                                     | Postgres `notification`; consumes `checkout.orders.v1`                                                                       |
| **payment-mock** | Payments, in memory; signed, delayed, sometimes failing or duplicated webhooks             | checkout (webhooks)                                                                                                          |
| **ops-mcp**      | Nothing: read-only tools for an AI assistant, plus the operator CLI (DLQ, replay, rebuild) | Postgres (read-only), Prometheus, Loki, Redpanda                                                                             |

Infrastructure: one Postgres with one schema per service (no service reads another's tables), Redpanda (Kafka API) for events, Redis for the cache and rate limits, Caddy as the only public entry point (`/internal` and `/metrics` are never routed), Prometheus, Grafana, Loki and Alloy for observability.

## A purchase, end to end

1. **Browse:** `GET /api/stores/:id/products` is served by the catalog from Redis or its own table. It never calls inventory, so a slow inventory cannot take browsing down.
2. **Reserve:** `POST /api/cart/reserve` passes auth, a per-user rate limit and a bounded waiting room, then one SQL statement in inventory decrements `available` only if enough is left, inserts the reservation and writes `inventory.reservation-created` to the outbox. Sold out answers 409, from memory once the product is known to be gone.
3. **Checkout:** `POST /api/checkout` with an Idempotency-Key derives a deterministic order id, holds the reservation in inventory (synchronous, so the buyer gets an answer), stores the order and `order.placed` in one transaction, and asks the provider for payment.
4. **Payment:** the provider's signed webhook (or the sweeper asking the provider) settles the order to `CONFIRMED` or `FAILED`, with `order.confirmed` / `order.failed` in the same transaction.
5. **Back to inventory:** consuming those events, inventory confirms the reservation (units sold) or releases it (units back on sale).
6. **Read model and buyer:** inventory's events update the catalog within seconds; the notification worker records the message for the buyer.

## Data model

Each service owns one Postgres schema; invariants live in the database (CHECK, UNIQUE, foreign states), not only in code.

**inventory**

| Table          | Key columns                                                                                                                                                       | Guarantees                                                                                                                                                                   |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stock_items`  | `(store_id, product_id)`, `available`, `reserved`, `version`, `unit_price_minor`                                                                                  | `available >= 0`, `reserved >= 0`: stock cannot go negative. `version` increases on every change and orders the product's events                                             |
| `reservations` | `id`, store, product, `user_id`, `quantity`, `status` (`ACTIVE` → `HELD` → `CONFIRMED` / `RELEASED`), `order_id`, `release_reason`, `expires_at`, `stock_settled` | a release always has a reason; `HELD` and `CONFIRMED` always reference an order; one reservation per order; partial indexes for the expiry sweep and unsettled confirmations |
| `outbox`       | `position`, `event_id`, `topic`, `message_key`, `aggregate_version`, `envelope`, `published_at`                                                                   | unique `(message_key, aggregate_version)`; unpublished rows indexed for the relay                                                                                            |

**checkout**

| Table                | Key columns                                                                                                                                                                                                               | Guarantees                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `orders`             | `id` (derived from user + Idempotency-Key), `user_id`, `idempotency_key`, `reservation_id`, store, product, `quantity`, `amount_minor`, `currency`, `status`, `failure_reason`, `payment_id`, `payment_status`, `version` | unique `(user_id, idempotency_key)` and one order per reservation, so retries converge on one order |
| `processed_webhooks` | `event_id`                                                                                                                                                                                                                | a webhook is applied at most once                                                                   |
| `outbox`             | as in inventory                                                                                                                                                                                                           | as in inventory                                                                                     |

**catalog**: `store_products` (`store_id`, `product_id`, `available`, `reserved`, `version`, `updated_at`), written only if the event's version is newer; `stores` (`store_id`, `lat`, `lng`, 500 seeded dark stores).

**notification**: `notifications` (`event_id` primary key, `order_id`, `user_id`, `kind`, `message`, `sent_at`); the primary key is the idempotency.

**Events** share one envelope (`eventId`, `eventType`, `schemaVersion`, `occurredAt`, `producer`, `correlationId`, `causationId`, `aggregateId`, `aggregateVersion`, `payload`). Inventory events are keyed `storeId:productId` on `inventory.events.v1`, order events by order id on `checkout.orders.v1`, 12 partitions each. Every schema is in [docs/asyncapi.json](docs/asyncapi.json).

## Trade-offs

| Decision                    | Chosen                                                                                     | Instead of                                                     | Why, and what it costs                                                                                                                                                                               |
| --------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where oversell is prevented | One conditional `UPDATE` on the stock row in Postgres                                      | Redis counters, distributed locks                              | The database re-checks `available >= qty` after every lock wait, so it is correct by construction. Cost: one hot row per product serialises its buyers; see "What breaks first at 10x" in the README |
| Reserve durability          | Asynchronous commit for reserves only                                                      | Waiting for the disk on every reserve                          | The hot row is not locked across a disk flush. A crash can lose the last fraction of a second of reservations, which only puts units back on sale and never oversells                                |
| Confirmation                | Durable status change first, counter move in a separate fast step, repaired by the sweeper | One transaction holding the stock row through a durable commit | Measured: that one transaction stalled every buyer behind payment confirmations. Cost: a confirmed unit counts as reserved for a few milliseconds                                                    |
| Cross-service consistency   | Saga with compensation, synchronous hold, asynchronous payment                             | Distributed transactions                                       | Each service stays available on its own. Cost: eventual consistency, so the catalog can lag by a second or two                                                                                       |
| Publishing events           | Transactional outbox, one relay per service (advisory lock)                                | Writing to Kafka from the request                              | No dual writes, per-key order. Cost: up to 100 ms of publish delay, and one relay per service caps publish throughput                                                                                |
| Broker                      | Redpanda (Kafka API)                                                                       | RabbitMQ, SQS, Redis Streams                                   | Per-key ordering, replay and consumer groups, and a single light binary that fits a free VM; a managed Kafka is a configuration change                                                               |
| Delivery                    | At least once, idempotent consumers (event id, aggregate version)                          | Exactly once                                                   | Simple and robust under crashes; duplicates are dropped by design                                                                                                                                    |
| Spike protection            | Per-user rate limit, then a bounded in-process waiting room, 429 + Retry-After             | Unbounded queueing                                             | Overload is refused fast instead of timing out on the database. Cost: the waiting room is per instance, not global                                                                                   |
| Read model writes           | Asynchronous commit for catalog and notification                                           | Durable commits                                                | Both can be rebuilt from events; it frees database CPU at the peak                                                                                                                                   |
| Payments that arrive late   | Ask the provider before failing; refund a success that comes too late                      | Trusting timeouts alone                                        | No unit is both sold and released, and no buyer pays for an order that failed                                                                                                                        |
| Deployment                  | One Oracle Always Free VM with Docker Compose; a Helm chart for Kubernetes                 | Managed cloud services                                         | Free. Cost: everything shares four cores, which sets latency at the peak                                                                                                                             |
| AI ops                      | An MCP server with read-only tools; the user's assistant brings the model                  | An LLM inside the system                                       | No model cost or keys; read-only by construction                                                                                                                                                     |
