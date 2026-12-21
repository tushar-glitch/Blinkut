# Blinkut Flash Sale

Backend for a festival-night flash sale across Blinkut's dark stores: a burst of buyers competing for a limited stock of hot products.

## Goals

- **Zero oversell** under heavy concurrency.
- **Stay up during the spike**: shed load gracefully instead of falling over.
- **Fresh stock in the app**: what users see tracks the shelves within seconds.

## Approach

A small set of event-driven TypeScript services (catalog, inventory, checkout, notifications) connected through a message broker. Details are documented here as each part lands.

## Repository layout

A pnpm workspace:

| Path                  | Contents                                                                           |
| --------------------- | ---------------------------------------------------------------------------------- |
| `apps/`               | Deployable services (added as they are built)                                      |
| `packages/contracts/` | Shared API and event schemas (Zod), the source of truth for every service boundary |

## Events

Every event travels in a common envelope (id, type, schema version, correlation and causation ids, aggregate id and version). Consumers use `aggregateVersion` to ignore events they have already applied, so redelivery and replay are safe.

Inventory events are published to `inventory.events.v1`, keyed by `storeId:productId`, and each one carries the resulting stock level:

- `inventory.stock-adjusted`
- `inventory.reservation-created`
- `inventory.reservation-confirmed`
- `inventory.reservation-released`

## Development

```sh
pnpm install
pnpm build
pnpm lint
```

## Status

Work in progress: workspace tooling and shared contracts.

## Requirements

- Node.js 26 LTS, 26.15.1 or newer (see `.nvmrc`)
- pnpm 12
