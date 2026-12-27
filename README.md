# Blinkut Flash Sale

Backend for a festival-night flash sale across Blinkut's dark stores: a burst of buyers competing for a limited stock of hot products.

## Live deployment

|                                |                                                                                        |
| ------------------------------ | -------------------------------------------------------------------------------------- |
| API                            | `https://155-248-249-12.sslip.io/api` (for example `GET /api/stores/blr-001/products`) |
| Health                         | `https://155-248-249-12.sslip.io/health`                                               |
| Dashboard (Grafana, read-only) | `https://155-248-249-12.sslip.io/grafana/`                                             |
| API and event documents        | `https://155-248-249-12.sslip.io/docs/openapi.json`, `/docs/asyncapi.json`             |

The test hooks are on (`POST /api/eval/setup`), and the webhook secret is `whsec_aiopen_r2_test`. Smoke test from anywhere: `node scripts/smoke.mjs https://155-248-249-12.sslip.io`.

## Goals

- **Zero oversell** under heavy concurrency.
- **Stay up during the spike**: shed load gracefully instead of falling over.
- **Fresh stock in the app**: what users see tracks the shelves within seconds.

## Approach

Event-driven TypeScript services behind one gateway. Inventory's Postgres row is the only truth for stock; every other view of it is fed by events published through transactional outboxes.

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

Solid lines are synchronous calls; dotted lines are asynchronous (events, scrapes). A sale request flows: the **catalog** shows stock from its projection without touching inventory; **reserve** is one conditional `UPDATE` in inventory (so stock cannot go negative) plus an outbox row in the same transaction; **checkout** holds the reservation synchronously, records the order and its `order.placed` event together, and asks the provider for payment; the provider's signed webhook settles the order, whose event makes inventory confirm or release the units; the **notification worker** tells the buyer. Each piece is described below.

## Repository layout

A pnpm workspace:

| Path                    | Contents                                                                                                                         |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `apps/inventory/`       | Inventory service (NestJS on Fastify): stock per store and product, reservations                                                 |
| `apps/catalog/`         | Catalog service: per-store stock read model projected from inventory events                                                      |
| `apps/checkout/`        | Checkout service: orders and the payment saga across inventory and the payment provider                                          |
| `apps/payment-mock/`    | Mock payment provider: delayed settlement, signed webhooks that are sometimes lost, repeated or retried                          |
| `apps/notification/`    | Notification worker: tells buyers what happened to their order, once per order event                                             |
| `apps/ops-mcp/`         | Ops copilot: MCP server with read-only tools over metrics, stock, orders and event traces                                        |
| `packages/contracts/`   | Shared API and event schemas (Zod), the source of truth for every service boundary                                               |
| `packages/platform/`    | Framework-agnostic runtime pieces: structured logging with correlation ids, config validation, access tokens, webhook signatures |
| `packages/service-kit/` | NestJS pieces every HTTP service shares: bootstrap with correlation, problem+json errors, Zod validation, bearer auth, pollers   |

## API and event documents

[`docs/openapi.json`](docs/openapi.json) (OpenAPI 3.1, every public route plus the eval and internal ones) and [`docs/asyncapi.json`](docs/asyncapi.json) (AsyncAPI 3.0, both topics and every event) are generated from the Zod contracts with `pnpm --filter @blinkut/contracts generate:docs`, and a test fails if they drift. The gateway serves them at `/docs/openapi.json` and `/docs/asyncapi.json`.

## Events

Every event travels in a common envelope (id, type, schema version, correlation and causation ids, aggregate id and version). Consumers use `aggregateVersion` to ignore events they have already applied, so redelivery and replay are safe.

Inventory events are published to `inventory.events.v1`, keyed by `storeId:productId`, and each one carries the resulting stock level:

- `inventory.stock-adjusted`
- `inventory.reservation-created`
- `inventory.reservation-confirmed`
- `inventory.reservation-released`

Order events are published to `checkout.orders.v1`, keyed by `orderId`:

- `order.placed`
- `order.confirmed`
- `order.failed` (payment failed or timed out)
- `order.payment-refunded` (a payment that lands after the order failed is refunded, never confirmed)

## API conventions

- Public HTTP bodies use `snake_case`, matching the evaluation contract (`store_id`, `reservation_id`, ...). Events use `camelCase`.
- Errors follow [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem details (`application/problem+json`) with a stable `code`, e.g. `SOLD_OUT`, `OVERLOADED`, `IDEMPOTENCY_CONFLICT`.
- Authenticated endpoints take `Authorization: Bearer <JWT>` (HS256, `sub` = user id, `exp` required).
- Money is integer minor units (`amount_minor`, paise) in `INR`.
- Payment webhooks carry `X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256>` over `"<t>.<raw body>"`.

## Development

Local infrastructure (Postgres, Redis, Redpanda) runs in Docker; ports are bound to `127.0.0.1` only.

```sh
docker compose up -d
pnpm install
pnpm build          # packages must be built before services and tests import them
pnpm test           # starts one Postgres 19, Redpanda and Redis via Testcontainers (Docker must be running); each test file gets its own database
pnpm lint
cp apps/inventory/.env.example apps/inventory/.env
pnpm --filter @blinkut/inventory migrate
pnpm --filter @blinkut/inventory start   # http://localhost:3001/health
cp apps/catalog/.env.example apps/catalog/.env
pnpm --filter @blinkut/catalog migrate
pnpm --filter @blinkut/catalog start     # http://localhost:3002/api/stores/<store>/products
cp apps/checkout/.env.example apps/checkout/.env
pnpm --filter @blinkut/checkout migrate
pnpm --filter @blinkut/checkout start    # http://localhost:3003
cp apps/payment-mock/.env.example apps/payment-mock/.env
pnpm --filter @blinkut/payment-mock start  # http://localhost:3004
```

### Running the whole system

```sh
docker compose --profile app up -d --build   # all services behind Caddy on http://localhost:8080, Grafana at /grafana/
node scripts/smoke.mjs                       # end-to-end check through the public API
```

Each service image is built from the one `Dockerfile` (`--build-arg APP=<service>`) and runs its migrations on start. Caddy (`deploy/Caddyfile`) is the only public entry point and routes `/api/*` to the owning service; `/internal` is never exposed. The smoke test seeds a product, has more buyers than units race for it, checks out every winner (retrying each with the same key), waits for every order to settle, and then for the catalog to show the failed orders' units back on sale, which exercises every event path. Redis is published on host port 6380 so it does not clash with a local Redis.

Every request gets an `x-correlation-id` (a safe client-supplied value is kept, anything else is replaced), echoed in the response and stamped on every log line.

## Data model (inventory)

Each service owns a Postgres schema; inventory owns `inventory`. Invariants are enforced by the database, not only by application code:

| Table          | Purpose                                                                        | Guarantees                                                                                                         |
| -------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `stock_items`  | Stock per store and product (the aggregate)                                    | `available >= 0` and `reserved >= 0` (CHECK), so stock can never go negative; `version` increments on every change |
| `reservations` | Holds with a TTL: `ACTIVE` → `HELD` → `CONFIRMED`, or `RELEASED` with a reason | a release always has a reason; `HELD`/`CONFIRMED` always reference an order; at most one reservation per order     |
| `outbox`       | Events written in the same transaction as the state change                     | unique `(message_key, aggregate_version)`; unpublished rows indexed for the relay                                  |

Migrations are forward-only SQL, registered explicitly and run with `pnpm --filter @blinkut/inventory migrate`.

### Reserving stock

A reservation is a single SQL statement (three CTEs), so the hot stock row is locked for one round trip:

1. `UPDATE stock_items SET available = available - qty, reserved = reserved + qty, version = version + 1 WHERE ... AND available >= qty`. Concurrent buyers queue on the row lock and Postgres re-checks the condition against the committed row, so the last unit can only be taken once.
2. Insert the reservation (`ACTIVE`, expiring after `RESERVATION_TTL_SECONDS`, default 300, computed from the database clock).
3. Insert `inventory.reservation-created` into the outbox, carrying the new stock level and version.

Either all three happen or none do, so there is no state change without its event and no event without its state change.

When a product runs out, each instance remembers its level for one second and answers further requests that exceed it with `SOLD_OUT` without touching the database. Releases on the same instance clear the entry immediately; another instance's release is seen within that second.

### Publishing events

An outbox relay polls unpublished rows every `OUTBOX_RELAY_INTERVAL_MS` (default 100, 0 disables), in `position` order, and publishes them to Redpanda keyed by `storeId:productId` with an idempotent producer (`acks=all`). Rows are marked published only after the broker acknowledges them. Delivery is therefore at least once: a crash in between republishes the batch, and consumers drop duplicates by event id and aggregate version. A transaction-scoped advisory lock lets only one relay publish at a time, which keeps per-key order with any number of instances. The topic is created on start with 12 partitions.

### Reservation lifecycle

```
ACTIVE --hold(order)--> HELD --confirm--> CONFIRMED
  |                       |
  +--expired--> RELEASED <+--payment failed / timed out / lease lapsed
```

Every transition is a compare-and-set on the current status, so a retried or duplicated call changes nothing the second time. A release returns the units to `available`, writing its event to the outbox in the same transaction.

Confirm is split in two so the product's stock row, the one every buyer queues on, is never locked across a disk flush (under a sale that stalled reserves behind every payment confirmation). First one durable statement marks the reservation `CONFIRMED` with `stock_settled = false`: from that moment the unit is sold, and since a confirmation never touches `available` no later step can oversell. Then a fast asynchronous commit moves the units out of `reserved` and writes the `inventory.reservation-confirmed` event. If that commit is lost (a crash), the sweeper settles the confirmation again; claiming the flag makes a duplicate settle a no-op. Until settled, a confirmed unit is counted in `reserved`, so the ledger always adds up.

- **Hold** is synchronous: checkout calls `POST /internal/reservations/:id/hold` (`x-internal-token`, body `{"user_id", "order_id"}`) and gets back store, product, quantity and unit price, or 409 `RESERVATION_UNAVAILABLE`. Holding again for the same order succeeds again, so checkout retries are safe.
- A hold is a **lease** of `RESERVATION_HOLD_SECONDS` (default 900). Checkout fails unpaid orders far sooner, so the lease only matters if checkout crashed mid-saga: then the sweeper takes the units back (`PAYMENT_TIMEOUT`) instead of stranding them.
- **Confirm and release** arrive as events: inventory consumes `checkout.orders.v1` (group `inventory-order-saga`); `order.confirmed` confirms, `order.failed` releases. Both are compare-and-set, so redelivery is harmless. A confirm for a reservation that was already released is logged as an error for reconciliation.

A sweeper settles stray confirmations and releases expired reservations and lapsed holds every `RESERVATION_SWEEP_INTERVAL_MS` (default 1000, 0 disables) in batches, using `FOR UPDATE SKIP LOCKED` so any number of instances can sweep at once.

### Spike protection

A request to reserve passes, cheapest check first:

1. **Auth**: a valid bearer token.
2. **Per-user rate limit**: `RESERVE_RATE_LIMIT_PER_SECOND` (default 5) per user, counted in Redis with an atomic script so every instance shares the count. Over it: 429 `OVERLOADED` with `Retry-After` set to what is left of the window. If Redis is down the limiter lets requests through; the next two layers still protect the database.
3. **Waiting room**: at most `RESERVE_MAX_ACTIVE` (default 20, about twice the database pool) reservations run at once per instance; up to `RESERVE_MAX_WAITING` more wait in arrival order for up to `RESERVE_MAX_WAIT_MS`. A request that finds the room full, or waits too long, gets 429 with `Retry-After: 1` straight away. This is the backpressure: overload turns into fast, honest answers instead of a pile of requests timing out together.
4. **Sold-out gate**: once a product is out, further requests are answered from memory (above).

### `POST /api/cart/reserve`

Body `{"store_id", "product_id", "qty"}` (`qty` 1–10, default 1).

| Status | Body                                              |
| ------ | ------------------------------------------------- |
| 201    | `{"reservation_id", "expires_at"}`                |
| 400    | `VALIDATION_FAILED`                               |
| 401    | `UNAUTHORIZED`                                    |
| 404    | `NOT_FOUND`: the store does not sell this product |
| 409    | `SOLD_OUT`                                        |
| 429    | `OVERLOADED`, with `Retry-After`                  |

### `POST /api/eval/setup`

Test hook, registered only when `EVAL_ENABLED=true` (otherwise 404). Body `{"store_id", "product_id", "stock", "users"}` (`users` up to 10,000). It resets the product to exactly `stock` available, cancels its open reservations, emits `inventory.stock-adjusted` (`SEEDED`) and returns `{"users": [{"id", "token"}]}`. Tokens last `ACCESS_TOKEN_TTL_SECONDS` (default 3600).

## Catalog read model

The catalog service consumes `inventory.events.v1` (group `catalog-stock-projector`) into `catalog.store_products`, one row per store-product holding the latest stock snapshot and the inventory version it came from. Because every event carries the full stock level, projecting is an upsert guarded by `version < incoming version`: duplicates and late arrivals change nothing, so offsets can be committed after the write with at-least-once delivery. Events for one store-product share a partition, so partitions are consumed concurrently without reordering a product. Unreadable messages are logged and skipped.

Reads never call inventory, so the catalog keeps answering when inventory is slow or down.

Responses are cached in Redis per store for `CATALOG_CACHE_TTL_MS` (default 2000). The projector deletes a store's entry after every change it applies, so a hit reflects the latest projected state; the TTL only bounds the rare read that loads just before a change and writes back after the delete. Concurrent misses for one store share a single query. Redis is optional at runtime: commands time out after 100 ms and fail fast while it is away, and reads fall back to Postgres. Responses also carry `Cache-Control: public, max-age=1` so a gateway can absorb bursts.

### `GET /api/stores/:storeId/products`

`{"store_id", "products": [{"product_id", "available", "in_stock", "updated_at"}]}`, ordered by `product_id`; a store with no stock yet returns an empty list.

### `GET /api/products/:productId/nearest-stores?lat=&lng=&limit=`

When the buyer's store is sold out: the closest stores (up to `limit`, default 5, max 20) that still have the product, as `{"product_id", "stores": [{"store_id", "distance_km", "available"}]}`, nearest first. Distance is the great-circle (haversine) distance computed in Postgres against `catalog.stores`, which a migration seeds with 500 dark stores, 100 around each of Bengaluru, Mumbai, Delhi, Hyderabad and Chennai (`blr-001`..`maa-100`). Stores without a location, such as eval stores, are not returned.

### `POST /api/cart/reserve-nearest`

Fulfils from the nearest store that has stock: body `{"product_id", "qty", "lat", "lng"}` with the buyer's token, answer `{"reservation_id", "expires_at", "store_id", "distance_km"}`. Inventory asks the catalog for the five nearest stores showing enough stock and reserves at the first one that inventory itself confirms, in distance order, so a stale catalog only costs a try at the next store, never an oversell. It has the same rate limit and waiting room as reserve; 409 `SOLD_OUT` when no nearby store has enough, 503 with Retry-After if the store lookup is down. The reservation then goes through checkout like any other.

## Checkout

### `POST /api/checkout`

Bearer token, `Idempotency-Key` header (1–255 characters, required), body `{"reservation_id"}`. Returns 201 with the order (`id`, `status`, `failure_reason`, `reservation_id`, `store_id`, `product_id`, `qty`, `amount_minor`, `currency`, timestamps).

1. The order id is derived from (user, key), so every retry names the same order, even after a crash mid-request.
2. Inventory holds the reservation for that order (synchronous, idempotent). If it cannot: 409 `RESERVATION_UNAVAILABLE`, and nothing is recorded.
3. The order (`PENDING_PAYMENT`, amount = unit price × qty) and its `order.placed` event are written in one transaction.
4. The provider is asked for payment (idempotent per order). If it is unreachable the order is still returned; a retry, or the payment sweeper, asks again.

A repeat with the same key returns the same order; the same key with another reservation is 409 `IDEMPOTENCY_CONFLICT`. A slow or failing dependency answers 503 `OVERLOADED` with `Retry-After` after `DEPENDENCY_TIMEOUT_MS` (default 2000).

### Payment saga

```
order.placed ──► payment.succeeded (webhook, or found by asking) ──► CONFIRMED ──► order.confirmed ──► inventory confirms
     │
     ├──► payment.failed ──────────────────────────────────────────► FAILED ──► order.failed ──► inventory releases
     └──► no verdict after PAYMENT_TIMEOUT_SECONDS (provider asked first) ► FAILED (PAYMENT_TIMEOUT)

late payment.succeeded on a FAILED order ──► refund ──► order.payment-refunded   (never confirmed)
```

- `POST /api/payments/webhook` checks `X-Signature` (HMAC-SHA256 over `"<t>.<raw body>"`, `WEBHOOK_SECRET`, 5-minute tolerance) on the exact bytes received before parsing; bad or stale signatures get 400 `INVALID_SIGNATURE`. Each event id is recorded in the same transaction as its effect, so duplicate deliveries are acknowledged and ignored. Besides our provider's format, the endpoint reads the common shapes other providers send: flat (`{"order_id", "status"}`), nested under `data`, Stripe-like (`data.object` with `metadata.order_id`) and Razorpay-like (`payload.payment.entity` with `notes.order_id`). It finds our order id (a UUID) wherever it sits, takes the status from a status field or else the event type (`paid`, `captured`, `succeeded` → succeeded; `failed`, `declined`, `cancelled` → failed; `refund…` → refunded), rejects a body whose type and status contradict each other, and without an event id dedupes exact redeliveries by the body's hash.
- Every report, by webhook or by asking the provider, is applied under the order's row lock as a compare-and-set, and a payment status only moves forward, so webhooks, retries and sweepers on any instance agree.
- A payment sweeper (`PAYMENT_SWEEP_INTERVAL_MS`) fails orders still unpaid after `PAYMENT_TIMEOUT_SECONDS` (default 120), but first asks the provider: a payment whose webhook was lost is confirmed, not failed. It also settles refunds that are owed, retrying until the provider confirms.
- A payment that succeeds later than `CONFIRM_DEADLINE_SECONDS` (default 600) after the order was placed is refunded instead of confirmed, because inventory's hold (a 900-second lease) may be gone by then.

### `GET /api/orders/:id`

The order, to its owner only (404 otherwise).

## Notifications

The notification worker consumes `checkout.orders.v1` (group `notification-worker`) and tells the buyer about each order event: placed, confirmed, cancelled (with the reason) and late-payment refund. The push channel is mocked as a log line. The send runs inside the transaction that inserts `notification.notifications`, keyed by event id: a failed send rolls back and is retried, a redelivered event finds its row and sends nothing, and the event id goes to the channel as its idempotency key for the one remaining case (a crash between send and commit). Its only HTTP routes are `/health` and `/metrics` (`notifications_sent_total`).

## Mock payment provider

Stands in for a real gateway so the saga meets real-world failure modes. `POST /v1/payments` (`x-internal-token`, idempotent per `order_id`) returns a `PENDING` payment that settles after `SETTLE_DELAY_MIN_MS`..`SETTLE_DELAY_MAX_MS`, failing with probability `PAYMENT_FAILURE_RATE`. The outcome is sent to `WEBHOOK_URL` as `payment.succeeded` / `payment.failed`, signed with `WEBHOOK_SECRET` (`X-Signature: t=..,v1=..`) and retried with backoff on any non-2xx. With probability `WEBHOOK_DROP_RATE` the webhook is never sent (the payment still settles, so the merchant must ask `GET /v1/payments/:id`), and with `WEBHOOK_DUPLICATE_RATE` it is sent twice with the same event id. `POST /v1/payments/:id/refund` refunds a settled payment and reports `payment.refunded`. State is in memory.

## Observability

Every service serves Prometheus metrics at `/metrics` (not routed by the gateway):

| Metric                                                                               | What it answers                                                                |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| `http_server_request_duration_seconds{method,route,status_code}`                     | RED per route: rate, errors (by status) and latency buckets                    |
| `reservations_total{outcome,answered_by}`                                            | Reserve outcomes, and how many the sold-out gate answered without the database |
| `admission_active`, `admission_waiting`, `admission_shed_total{reason}`              | Waiting-room occupancy and what was shed                                       |
| `rate_limited_total{limiter}`                                                        | Requests over a per-user limit                                                 |
| `outbox_events_published_total{schema}`, `outbox_oldest_unpublished_seconds{schema}` | Event throughput, and how far publishing is behind                             |
| `events_consumed_total{group,outcome}`, `event_handle_duration_seconds{group}`       | Consumer throughput, failures and handling time                                |
| `catalog_projection_lag_seconds`                                                     | Read-model freshness: inventory change to catalog                              |
| `order_events_total{event,reason}`                                                   | Orders placed, confirmed, failed (by reason) and refunded                      |

Prometheus (`deploy/prometheus/prometheus.yml`) scrapes every replica of every service, found through Docker's DNS. Grafana is provisioned with the **Blinkut flash sale** dashboard (`deploy/grafana/dashboards/flash-sale.json`) and served read-only at `/grafana/` through the gateway (`GRAFANA_ADMIN_PASSWORD` for editing). Its rows: RED per service and route; reserve outcomes, waiting room and orders; outbox backlog age, catalog freshness and event throughput. Under a local 200 req/s run the catalog's p95 projection lag was about 2 s.

Routes are labelled by template, never by raw URL. Logs are one JSON line per request (`route`, `statusCode`, `responseTimeMs`) carrying the `correlationId`, which also travels in every event envelope and on service-to-service calls, so one checkout can be followed through inventory, Kafka and the catalog. A request that failed (5xx) is logged at `error` and one that was shed (429) at `warn`. Sold-out answers (409), by far the most common response of a sale and already counted in `reservations_total`, are logged only at `debug`, so the deployment keeps every other request line at `info` (about a line per reservation, checkout, hold and webhook) without a flood at the peak.

Grafana Alloy (`deploy/alloy/config.alloy`) ships every container's output to Loki (`deploy/loki/loki.yml`, kept 7 days), labelled by `service` and `level`. Grafana has Loki as a data source next to Prometheus, and the dashboard's **Logs** row shows errors and warnings per service per minute next to the error lines themselves (search a `correlationId` there to follow one request). The ops copilot searches the same logs.

### Ops copilot (MCP)

`apps/ops-mcp` is a Model Context Protocol server (stdio) that lets an AI assistant operate the sale with read-only tools. Its database sessions are read-only and time-boxed (`default_transaction_read_only`, 5 s statement timeout), so nothing an assistant asks can change state.

| Tool                    | Answers                                                                                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `flash_sale_health`     | Up, req/s, 5xx ratio and p95 per service; reserve outcomes; shedding; outbox backlog; catalog lag; plain-language findings                 |
| `promql_query`          | Any instant PromQL query, now or at a past `time`                                                                                          |
| `promql_range`          | A PromQL query over a window, one point per step: how a metric moved around an incident                                                    |
| `log_counts`            | Log lines per service and level per step: when an error spike started and where                                                            |
| `search_logs`           | Log lines by service, level and text (for example a correlation id) in a window, newest first                                              |
| `stock_status`          | One product's ledger: available/reserved, reservations by status, latest events                                                            |
| `order_trace`           | One order end to end: state, payment, its reservation and every event both services wrote                                                  |
| `events_by_correlation` | Every event one request caused, across both outboxes                                                                                       |
| `stuck_work`            | Unpaid orders past an age, refunds owed, holds about to lapse, unpublished events                                                          |
| `restock_suggestions`   | Store-products that run out within `cover_hours` at the rate they sold over `window_hours`, with how many units to send, most urgent first |

There is no model inside: the assistant that connects brings its own (Claude Code, Claude Desktop or any MCP client), and the server only exposes facts. With the stack running and the package built, Claude Code picks it up from `.mcp.json`; any MCP client can run `node apps/ops-mcp/dist/main.js` with `DATABASE_URL`, `PROMETHEUS_URL` and `LOKI_URL`. Ask, for example, "why did checkout errors spike at 20:03?" (it reads `log_counts` and `promql_range` around 20:03, then `search_logs` for that minute), "why is order … still pending?", "is the sale healthy?" or "what should blr-001 restock before tonight?".

Against the deployment, forward the three ports over SSH (they listen only on the VM's loopback) and keep `.mcp.json` as it is:

```sh
ssh -i <key> -N -L 5432:localhost:5432 -L 9090:localhost:9090 -L 3100:localhost:3100 ubuntu@<vm-ip>
```

### Dead letters and replay

Consumers split failures by kind. A transient one (the database is down) is retried with backoff up to 5 s, holding the partition, because skipping an `order.confirmed` to keep going would be worse than waiting. A **poison** message (unreadable, or not a valid event) is moved at once to `<topic>.dlq` with headers saying why and where it came from (`dlq-reason`, `dlq-group`, `dlq-source-topic/partition/offset`), and consumption moves on; `events_consumed_total{outcome="dead_lettered"}` counts them.

`apps/ops-mcp` also ships an operator CLI (`pnpm --filter @blinkut/ops-mcp cli <command>`, with `DATABASE_URL` and `KAFKA_BROKERS`):

| Command                                                            | Does                                                                                                                              |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `dlq list --topic <topic>`                                         | Shows dead letters and why, without moving anything                                                                               |
| `dlq redrive --topic <topic>`                                      | Sends them back to the topic once the cause is fixed; its own consumer group remembers how far it got, so nothing is resent twice |
| `outbox replay --schema <inventory\|checkout> [--from <position>]` | Republishes history from the outbox, which keeps every event, in order                                                            |
| `catalog rebuild`                                                  | Empties the read model and replays every inventory event into it                                                                  |

Replays are safe by construction: consumers apply an event only if its aggregate version is newer than what they hold.

### Deploying to a VM (Oracle Always Free)

The whole compose stack runs on one Oracle Always Free Ampere A1 VM (arm64, up to 4 OCPU / 24 GB), which never sleeps or expires. On a fresh Ubuntu 24.04 VM with ports 80 and 443 open in its subnet's security list:

```sh
curl -fsSL https://raw.githubusercontent.com/tushar-glitch/Blinkut/master/deploy/oracle/setup.sh | bash
```

It installs Docker, opens 80/443 in the VM's own firewall (Oracle's images block them), clones the repo, generates secrets once into `.env` (the webhook secret stays the brief's), and starts everything with `deploy/oracle/compose.prod.yml`: Caddy on 80/443 with a Let's Encrypt certificate for `<ip>.sslip.io`, so HTTPS works without owning a domain (set `SITE_ADDRESS` in `.env` to use one). Re-running it deploys the latest `master`.

The **Load test deployment** workflow (Actions tab, run manually with the public URL) runs the smoke test and k6 from a GitHub runner, so the numbers do not depend on a home connection, and keeps the summary as an artifact.

### Kubernetes (Helm)

`deploy/helm/blinkut` deploys the five services: per service a Deployment (non-root, `/health` readiness and liveness probes, Prometheus scrape annotations, migrations as an init container), a Service and, for inventory, catalog and checkout, a CPU HorizontalPodAutoscaler. An Ingress carries only the public routes, as Caddy does in compose; `/internal` and `/metrics` stay inside the cluster, and `evalEnabled=false` drops the test hooks. Secrets go in one Secret (or `existingSecret`); a change rolls the pods. The mock provider keeps payments in memory, so it runs as exactly one replica. Postgres, Redis and Redpanda are not in the chart: point `secrets.DATABASE_URL` and `infrastructure.*` at managed services or their own charts.

```sh
docker build --build-arg APP=inventory -t <registry>/blinkut-inventory:<tag> .   # likewise for each service
helm install sale deploy/helm/blinkut --set image.registry=<registry> --set image.tag=<tag> \
  --set secrets.JWT_SECRET=... --set ingress.host=sale.example.com
```

CI lints the chart and validates the rendered manifests against the Kubernetes schemas (kubeconform).

## Continuous integration

`.github/workflows/ci.yml` runs on every push and pull request: install, build, typecheck, lint, format check and the full test suite (Testcontainers on the runner's Docker); then it starts the whole system with `docker compose --profile app up --wait`, runs the smoke test, the k6 load test (300 req/s for 30 s) and the chaos test against it, and keeps the load-test summary as an artifact. The runner shares 4 vCPUs between every container and k6, so CI gates oversell, unaccounted units and errors strictly but latency only loosely (p95 < 3 s); the latency target is measured on the deployment.

## Load test

`loadtest/flash-sale.js` (k6) runs the flash sale against a deployment through its public API: it seeds one hot product at one store (`STOCK`, default 500) for `USERS` buyers (default 1000), fires `RATE` reserve requests per second (default 1000) for `DURATION` (default 30s), and checks out every reservation won.

```sh
docker run --rm --network blinkut_default -v "$PWD/loadtest:/loadtest" -w /loadtest \
  -e BASE_URL=http://caddy grafana/k6:2.4.0 run flash-sale.js
```

409 and 429 are correct answers during a sale, so only other statuses count as errors. Oversell is judged on inventory's own ledger after the run (`GET /api/eval/inventory/:storeId/:productId`, eval-only, read in one snapshot): sold plus still-reserved units must not exceed the seeded stock, and available + reserved + sold must equal it exactly. Counting won reservations would be wrong: a failed payment legitimately puts its unit back on sale. The run fails on any oversold or unaccounted unit or an error rate of 1% or more. Latency is always reported but gated only when `P95_MS` is set (reserve p95 below it, checkout below twice it): the brief sets no latency target, and what p95 can be depends on the machine and the distance to it. It prints RPS, p95/p99 overall and per endpoint, error rate and oversell, and writes `loadtest/results/summary.json`.

### Results on the deployment

The **Load test deployment** workflow fired at the live deployment (one Oracle Always Free VM: 4 Ampere cores, 24 GB, Mumbai) from a GitHub-hosted runner, at the defaults: 1000 reserve req/s requested for 30 s, 500 units, 1000 buyers ([run](https://github.com/tushar-glitch/Blinkut/actions/runs/52084680390), commit `971c8aa`):

| Metric                               | Result                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------ |
| Requests per second (achieved)       | 797                                                                      |
| Oversold units                       | **0**                                                                    |
| Unaccounted units                    | **0** (available + reserved + sold = 500)                                |
| Error rate                           | **0%**                                                                   |
| Reservations won / orders placed     | 558 / 558 (more than 500 because failed payments put units back on sale) |
| Answers: sold out (409) / shed (429) | 24,901 / 1,344                                                           |
| p95 overall / reserve / checkout     | 1,480 ms / 1,386 ms / 3,573 ms                                           |
| p99 overall                          | 2,323 ms                                                                 |

Reading them:

- **Correctness held at full pressure**: one product at one store, about 800 buyers a second, and not a unit oversold or lost.
- **Latency is set by the box, not the design.** The whole system (Postgres, Redpanda, Redis, Caddy with TLS, six Node services, Prometheus, Grafana, Loki) shares four cores, and during the five to eight seconds the stock sells out they run at 95 to 100% (plus about 9% steal). Requests queue for CPU then; once the product is sold out, answers take a few milliseconds. The runner is also far from Mumbai, roughly 200 ms per round trip, and new HTTPS connections pay several.
- **The 429s are the waiting room working**: at the peak, reserves beyond what the box can serve within 1 s are turned away with Retry-After instead of piling up.
- **Achieved rate** is below the 1000 asked for because k6 runs out of virtual users while responses are slow at the peak.

The same test from a machine in India (about 140 ms away) gave 818 req/s, no 429s, reserve p95 306 ms and checkout p95 3.4 s. Every service runs as several replicas behind the gateway, so the next step up is more machines, not different code; see [What breaks first at 10x](#what-breaks-first-at-10x) for where it would go first.

On a 4-vCPU laptop running every container plus k6 (300 req/s for 20 s, 300 units): **0 oversold, 0 unaccounted, 0.04% errors**; p95 is CPU-bound there too.

### Chaos test

`scripts/chaos.sh` runs the sale for 60 s (300 units, 200 req/s) against the running stack and, while it runs, kills Redpanda for 10 s, then kills inventory, then checkout (SIGKILL, restarted 5 s later). While inventory is down the script also requires the catalog to keep answering 200 for the store, since it reads only its own model. Errors are expected while a service is down, so otherwise only the invariants are judged: once the system settles (every order out of `PENDING_PAYMENT`, both outboxes fully published, the catalog equal to inventory for the store), no unit may be oversold or unaccounted for, something must have sold, and confirmed orders must equal units sold. CI runs it after the load test.

A local run: 304 reservations won, 193 orders placed, settled to 174 `CONFIRMED` and 19 `FAILED`; ledger 15 available + 111 reserved + 174 sold = 300, catalog caught up, nothing lost in the outboxes. The 111 reserved are reservations whose checkout was refused while checkout or inventory was down; they return to sale when their TTL lapses.

## Walkthrough notes

### Consistency model

- **Inventory is strongly consistent, and it is the only place a sale is decided.** Every reserve is one conditional `UPDATE ... WHERE available >= qty` on the product's stock row. Postgres serialises writers on that row and re-checks the condition after each wait, so concurrent buyers are linearised per store and product, and `available` can never go below zero. A 201 from reserve is authoritative; a 409 means sold out at that instant.
- **Across services it is a saga with eventual consistency.** Checkout owns orders, inventory owns stock, and they agree through a synchronous hold (so the buyer gets an immediate answer) and then events. Every transition on either side is a compare-and-set on the current status, and payment status only moves forward, so retries, duplicate webhooks and redelivered events converge on one outcome. An Idempotency-Key maps to a deterministic order id, so concurrent retries land on the same order.
- **The catalog is an eventually consistent read model**, typically a second or two behind inventory (`catalog_projection_lag_seconds`). It may briefly show a unit that has just sold, never the reverse harm: buying goes through inventory, which says 409. Writes are guarded by the aggregate version, so late or replayed events cannot roll it back, and each write invalidates its cache entry.
- **Events are at least once and ordered per product.** State and event commit in one transaction (outbox); the relay publishes in commit order with one active relay per service, keyed by `storeId:productId`, so one product's events stay in one partition, in order. Consumers drop duplicates by event id and aggregate version.
- **Durability is chosen per write.** Confirmations, releases, orders and payments wait for the disk. Two kinds of write do not: a reservation (a crash can lose the last fraction of a second of them, and those units simply return to stock, which can never oversell) and the step that moves a confirmed unit from reserved to sold (the sweeper redoes it if lost). The catalog and notification records are rebuildable and commit asynchronously too.

### The hardest race

**A payment that succeeds after we have given up on it.** The provider's webhook is delayed, dropped or duplicated on purpose. If an order stays unpaid past `PAYMENT_TIMEOUT_SECONDS`, waiting forever would strand stock, but failing it blindly could release a unit someone has in fact paid for, and the unit could be sold twice.

The fix took three pieces:

1. Before failing an overdue order, the sweeper **asks the provider**. A payment whose webhook was lost is confirmed, not failed.
2. Every report, by webhook, by asking, on any checkout instance, is applied **under the order's row lock as a compare-and-set**, and payment status only moves forward. Whichever arrives second sees the first one's result.
3. A success that arrives after the order already failed, or later than `CONFIRM_DEADLINE_SECONDS` (inventory's hold is a 900-second lease and may be gone), is **refunded, never confirmed**. A refund owed is retried until the provider confirms it.

Inventory has the mirror image. A confirmation for a reservation the sweeper already released changes nothing (compare-and-set on `HELD`) and is logged as an error, so a unit is never both back on sale and sold.

The race that cost the most to find was a performance one. Under a live sale, reserves crawled at about 60 a second although Postgres can update that row thousands of times a second. Sampling `pg_stat_activity` mid-sale showed every reserve waiting on the stock row's lock, held by payment confirmations that kept the row locked through a durable disk flush. Confirmations now commit durably without touching the stock row and move the counters in a separate, single-statement asynchronous step; reserves run as one statement committed inside the server. In the same test from India, requests shed with 429 went from 1,165 to none and reserve p95 from about 1.1 s to about 0.3 to 0.5 s.

### Why Redpanda

The brief needs per-product ordering, replay and idempotent consumers, which is a partitioned, retained log: Kafka's model.

- **Ordering per key:** events are keyed by `storeId:productId`, so each product's history lands in one partition and is consumed in order. RabbitMQ and SQS standard queues do not give that per key; SQS FIFO does, at low throughput per group and only on AWS.
- **Replay:** a retained log can be re-read. `catalog rebuild` replays inventory's events into a fresh read model, and the DLQ redrive re-sends dead letters. A queue that deletes on acknowledgement cannot do this.
- **Consumer groups:** each service consumes at its own pace and scales by adding instances.
- **Why Redpanda rather than Apache Kafka:** it speaks the Kafka protocol (we use Confluent's Kafka client), so moving to a managed Kafka is a configuration change. It is a single binary with no JVM or ZooKeeper, so it fits on the same free 4-core VM as everything else. Redis Streams was the lighter alternative, but it is memory-bound and its retention and partitioning are weaker.

### What breaks first at 10x

Measured on the deployment, in order:

1. **CPU on the single VM, today.** At about 800 req/s the four cores are 95 to 100% busy during the sell-out seconds, which is why p95 rises. Every service is stateless and already runs as several replicas behind the gateway (and in the Helm chart, with autoscaling), so this is fixed with more machines, not different code.
2. **The hot stock row.** All reservations of one product at one store serialise on one row. A single Postgres row on this VM takes about 4,000 to 7,700 such updates a second (pgbench). That is enough for 10x across 20 products at 500 stores, because the traffic is spread over 10,000 rows, but not for 10x on one product at one store. The fix is to split a hot product's stock into N bucket rows and reserve from a random one, which keeps the same no-oversell guarantee per bucket. The sold-out gate already keeps the row out of it once stock is gone: after sell-out, 409s are answered from memory.
3. **Postgres write throughput.** An order costs about 19 commits across the four services' schemas. Each service already owns its schema, so the next step is separate Postgres instances per service, then read replicas for the catalog.
4. **The outbox relay.** One active relay per service (an advisory lock keeps per-key order) publishes in batches every 100 ms. At 10x it would be partitioned by key range across relays.
5. **The waiting room is per process.** Each replica admits its own share, which is fine with the gateway's least-connections balancing. A strict global queue would move into Redis.
6. **The mock payment provider** keeps state in memory and runs as one replica, but a real provider would replace it.

## Test logins

There are no fixed accounts. Buyers are minted by the test hook, which seeds stock and returns one signed token per buyer (valid an hour):

```sh
curl -s -X POST https://155-248-249-12.sslip.io/api/eval/setup -H 'content-type: application/json' \
  -d '{"store_id":"blr-001","product_id":"demo-1","stock":5,"users":2}'
# {"users":[{"id":"…","token":"…"},…]}  then: -H "authorization: Bearer <token>"
```

Grafana is open read-only at `/grafana/`; editing needs the admin password from the VM's `.env`. Each service lists its settings in `apps/<service>/.env.example`.

## Feature status

| Area                                                                                  | Status                                                        |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Catalog read model (CQRS) with Redis cache and invalidation                           | Done, live                                                    |
| Inventory: reserve, hold, confirm, release, TTL, zero oversell                        | Done, live; proven by tests, k6 and the chaos test            |
| Checkout saga with idempotency, mock provider, signed webhooks, compensation, refunds | Done, live                                                    |
| Outbox, idempotent consumers, per-product ordering, replay                            | Done, live                                                    |
| Notification worker                                                                   | Done, live                                                    |
| Rate limit, waiting room, backpressure; catalog independent of inventory              | Done, live                                                    |
| k6 load test on the deployment                                                        | Done; results above                                           |
| Structured, correlated logs (Loki), RED metrics, Grafana dashboard                    | Done, live                                                    |
| AI ops copilot (MCP) over logs, metrics and the databases                             | Done; runs locally, against the deployment over an SSH tunnel |
| Chaos test (G1), dead-letter queue and replay tool (G2)                               | Done; chaos runs in CI                                        |
| Bonus: nearest-store fulfilment, restock suggestions                                  | Done, live                                                    |
| Bonus: Helm chart                                                                     | Done; validated in CI, not running on a cluster               |

Next, with more time: serve the copilot over HTTPS from the deployment, split a hot product's stock across several rows, and give each service its own Postgres instance.

## AI usage log

An AI coding agent (Claude Code) did most of the engineering on this project; the author directed it.

- **The author:** set the requirements and constraints (TypeScript and NestJS, free-tier only, latest stable versions, small phased commits, minimal comments), approved the plan and each phase, chose between the options the agent presented (for example Oracle Always Free for hosting, an MCP server rather than a hosted model, and tuning performance rather than accepting the first load-test numbers), ran the GitHub load tests and created the cloud VM.
- **The agent:** proposed the architecture and stack, wrote the services, SQL, tests, CI, Helm chart, deployment scripts and docs, deployed to the VM, and diagnosed and fixed the load-test bottlenecks (Postgres lock waits on the hot stock row, CPU saturation) on the live system.
- **Afterwards:** the author went through the codebase to understand it before submitting.

## Requirements

- Node.js 26 LTS, 26.15.1 or newer (see `.nvmrc`)
- pnpm 12
