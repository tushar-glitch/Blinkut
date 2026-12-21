# Blinkut Flash Sale

Backend for a festival-night flash sale across Blinkut's dark stores: a burst of buyers competing for a limited stock of hot products.

## Goals

- **Zero oversell** under heavy concurrency.
- **Stay up during the spike**: shed load gracefully instead of falling over.
- **Fresh stock in the app**: what users see tracks the shelves within seconds.

## Approach

A small set of event-driven TypeScript services (catalog, inventory, checkout, notifications) connected through a message broker. Details are documented here as each part lands.

## Status

Work in progress. Repository foundation only.

## Requirements

- Node.js 26 LTS, 26.15.1 or newer (see `.nvmrc`)
- pnpm 12
