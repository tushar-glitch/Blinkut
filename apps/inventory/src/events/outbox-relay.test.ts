import { randomUUID } from 'node:crypto';
import {
  INVENTORY_EVENTS_TOPIC,
  inventoryEventSchema,
  type InventoryEvent,
} from '@blinkut/contracts';
import { KafkaJS } from '@confluentinc/kafka-javascript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InventoryDatabase } from '../database/schema.js';
import { ReservationService } from '../reservations/reservation.service.js';
import { StockGate } from '../reservations/stock-gate.js';
import { OutboxRelay } from '@blinkut/service-kit';
import { testKafkaBrokers } from '@blinkut/service-kit/testing';
import { startTestDatabase, type TestDatabase } from '../testing/postgres.js';

describe('OutboxRelay', () => {
  let testDb: TestDatabase;
  let brokers: string[];
  let reservations: ReservationService;
  const relays: OutboxRelay<InventoryDatabase>[] = [];

  beforeAll(async () => {
    testDb = await startTestDatabase();
    brokers = testKafkaBrokers();
    reservations = new ReservationService(
      testDb.db,
      { RESERVATION_TTL_SECONDS: 300, RESERVATION_HOLD_SECONDS: 900 },
      new StockGate(),
    );
  }, 240_000);

  afterAll(async () => {
    await Promise.all(relays.map((relay) => relay.disconnect()));
    await testDb.stop();
  });

  async function newRelay(): Promise<OutboxRelay<InventoryDatabase>> {
    const relay = new OutboxRelay({
      db: testDb.db,
      schema: 'inventory',
      topics: [INVENTORY_EVENTS_TOPIC],
      brokers,
      intervalMs: 0,
    });
    await relay.connect();
    relays.push(relay);
    return relay;
  }

  async function seedAndReserve(count: number): Promise<string> {
    const storeId = `store-${randomUUID()}`;
    await testDb.db
      .insertInto('stock_items')
      .values({
        store_id: storeId,
        product_id: 'product-1',
        available: count,
        unit_price_minor: 100,
        updated_at: new Date(),
      })
      .execute();
    for (let i = 0; i < count; i++) {
      await reservations.reserve({ storeId, productId: 'product-1', userId: 'u', quantity: 1 });
    }
    return storeId;
  }

  // The broker is shared by the whole test run, so only messages for these keys count.
  async function consumeAll(
    keys: Set<string>,
    expected: number,
  ): Promise<{ key: string; event: InventoryEvent }[]> {
    const kafka = new KafkaJS.Kafka({ kafkaJS: { brokers, logLevel: KafkaJS.logLevel.ERROR } });
    const consumer = kafka.consumer({ kafkaJS: { groupId: randomUUID(), fromBeginning: true } });
    const received: { key: string; event: InventoryEvent }[] = [];
    await consumer.connect();
    await consumer.subscribe({ topics: [INVENTORY_EVENTS_TOPIC] });
    const done = new Promise<void>((resolve) => {
      void consumer.run({
        eachMessage: ({ message }) => {
          const key = message.key?.toString() ?? '';
          if (!keys.has(key)) return Promise.resolve();
          received.push({
            key,
            event: inventoryEventSchema.parse(JSON.parse(message.value?.toString() ?? '')),
          });
          if (received.length >= expected) resolve();
          return Promise.resolve();
        },
      });
    });
    await Promise.race([done, new Promise((resolve) => setTimeout(resolve, 30_000))]);
    await consumer.disconnect();
    return received;
  }

  it('publishes every event once, keyed by store-product, in version order', async () => {
    const stores = await Promise.all([seedAndReserve(5), seedAndReserve(3)]);
    const relay = await newRelay();

    expect(await relay.drain()).toBe(8);
    expect(await relay.drain()).toBe(0);

    const unpublished = await testDb.db
      .selectFrom('outbox')
      .select('position')
      .where('published_at', 'is', null)
      .execute();
    expect(unpublished).toHaveLength(0);

    const messages = await consumeAll(new Set(stores.map((s) => `${s}:product-1`)), 8);
    expect(messages).toHaveLength(8);
    for (const [storeId, count] of [
      [stores[0], 5],
      [stores[1], 3],
    ] as const) {
      const forStore = messages.filter((m) => m.key === `${storeId}:product-1`);
      expect(forStore.map((m) => m.event.aggregateVersion)).toEqual(
        Array.from({ length: count }, (_, i) => i + 1),
      );
    }
  }, 60_000);

  it('lets only one of several concurrent relays publish a row', async () => {
    await seedAndReserve(40);
    const competing = await Promise.all([newRelay(), newRelay(), newRelay()]);

    const published = await Promise.all(competing.map((relay) => relay.drain()));

    expect(published.reduce((a, b) => a + b, 0)).toBe(40);
  }, 60_000);
});
