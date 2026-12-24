import { randomUUID } from 'node:crypto';
import type { InventoryEvent } from '@blinkut/contracts';
import { PoisonMessageError } from '@blinkut/service-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../testing/postgres.js';
import type { StoreProductsCache } from '../catalog/store-products-cache.js';
import { StockProjection } from './stock-projection.js';
import { StockProjector } from './stock-projector.js';

function stockAdjusted(storeId: string, version: number, available: number): InventoryEvent {
  return {
    eventId: randomUUID(),
    eventType: 'inventory.stock-adjusted',
    schemaVersion: 1,
    occurredAt: new Date(Date.UTC(2026, 11, 1, 0, 0, version)).toISOString(),
    producer: 'inventory',
    correlationId: 'corr-1',
    aggregateId: `${storeId}:product-1`,
    aggregateVersion: version,
    payload: {
      storeId,
      productId: 'product-1',
      stock: { available, reserved: 0 },
      reason: 'SEEDED',
    },
  };
}

const noCache = { invalidate: () => Promise.resolve() } as unknown as StoreProductsCache;

describe('StockProjection', () => {
  let testDb: TestDatabase;
  let projection: StockProjection;

  beforeAll(async () => {
    testDb = await startTestDatabase();
    projection = new StockProjection(testDb.db);
  }, 180_000);

  afterAll(async () => {
    await testDb.stop();
  });

  function rowOf(storeId: string) {
    return testDb.db
      .selectFrom('store_products')
      .select(['available', 'version'])
      .where('store_id', '=', storeId)
      .executeTakeFirst();
  }

  it('projects the first event and every newer one', async () => {
    const storeId = `store-${randomUUID()}`;
    expect(await projection.apply(stockAdjusted(storeId, 1, 10))).toBe(true);
    expect(await projection.apply(stockAdjusted(storeId, 2, 7))).toBe(true);
    expect(await rowOf(storeId)).toEqual({ available: 7, version: 2 });
  });

  it('ignores duplicates and events that arrive late', async () => {
    const storeId = `store-${randomUUID()}`;
    await projection.apply(stockAdjusted(storeId, 3, 4));

    expect(await projection.apply(stockAdjusted(storeId, 3, 4))).toBe(false);
    expect(await projection.apply(stockAdjusted(storeId, 2, 9))).toBe(false);
    expect(await rowOf(storeId)).toEqual({ available: 4, version: 3 });
  });

  it('marks messages that are not valid inventory events as poison, for the dead-letter topic', async () => {
    const projector = new StockProjector(projection, noCache);
    await expect(projector.handle(Buffer.from('{not json'))).rejects.toBeInstanceOf(
      PoisonMessageError,
    );
    await expect(projector.handle(Buffer.from('{"eventType":"x"}'))).rejects.toBeInstanceOf(
      PoisonMessageError,
    );
    await expect(projector.handle(null)).rejects.toBeInstanceOf(PoisonMessageError);
  });

  it('projects a valid message', async () => {
    const storeId = `store-${randomUUID()}`;
    const projector = new StockProjector(projection, noCache);
    await projector.handle(Buffer.from(JSON.stringify(stockAdjusted(storeId, 1, 5))));
    expect(await rowOf(storeId)).toEqual({ available: 5, version: 1 });
  });
});
