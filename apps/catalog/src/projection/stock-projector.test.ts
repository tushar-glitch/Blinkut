import { randomUUID } from 'node:crypto';
import { INVENTORY_EVENTS_TOPIC, storeProductsResponseSchema } from '@blinkut/contracts';
import { createLogger } from '@blinkut/platform';
import { createHttpApp } from '@blinkut/service-kit';
import { KafkaJS } from '@confluentinc/kafka-javascript';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { RedpandaContainer, type StartedRedpandaContainer } from '@testcontainers/redpanda';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../app.module.js';
import { testConfig } from '../testing/config.js';
import { startTestDatabase, type TestDatabase } from '../testing/postgres.js';
import { startTestRedis, type TestRedis } from '../testing/redis.js';

function stockEvent(storeId: string, version: number, available: number) {
  return {
    eventId: randomUUID(),
    eventType: 'inventory.stock-adjusted',
    schemaVersion: 1,
    occurredAt: new Date().toISOString(),
    producer: 'inventory',
    correlationId: randomUUID(),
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

describe('StockProjector over Redpanda', () => {
  let testDb: TestDatabase;
  let testRedis: TestRedis;
  let redpanda: StartedRedpandaContainer;
  let producer: KafkaJS.Producer;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    [testDb, testRedis, redpanda] = await Promise.all([
      startTestDatabase(),
      startTestRedis(),
      new RedpandaContainer('redpandadata/redpanda:v26.3.2').start(),
    ]);
    const brokers = redpanda.getBootstrapServers();
    const kafka = new KafkaJS.Kafka({
      kafkaJS: { brokers: [brokers], logLevel: KafkaJS.logLevel.ERROR },
    });
    const admin = kafka.admin();
    await admin.connect();
    await admin.createTopics({ topics: [{ topic: INVENTORY_EVENTS_TOPIC, numPartitions: 3 }] });
    await admin.disconnect();
    producer = kafka.producer();
    await producer.connect();

    app = await createHttpApp(
      AppModule.forRoot({
        config: testConfig({ PROJECTOR_ENABLED: 'true', KAFKA_BROKERS: brokers }),
        db: testDb.db,
        redis: testRedis.redis,
      }),
      createLogger('catalog', { level: 'silent' }),
    );
    await app.init();
  }, 240_000);

  afterAll(async () => {
    await producer.disconnect();
    await app.close();
    await Promise.all([testDb.stop(), testRedis.stop(), redpanda.stop()]);
  });

  async function availableAt(storeId: string): Promise<number | undefined> {
    const res = await app.inject({ method: 'GET', url: `/api/stores/${storeId}/products` });
    return storeProductsResponseSchema.parse(res.json()).products[0]?.available;
  }

  async function waitFor(check: () => Promise<boolean>, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!(await check())) {
      if (Date.now() > deadline) throw new Error('condition not met in time');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  it('projects published events into the API, keeping the newest version', async () => {
    const storeId = `store-${randomUUID()}`;
    const publish = (...events: ReturnType<typeof stockEvent>[]) =>
      producer.send({
        topic: INVENTORY_EVENTS_TOPIC,
        messages: events.map((event) => ({ key: event.aggregateId, value: JSON.stringify(event) })),
      });

    await publish(stockEvent(storeId, 1, 10), stockEvent(storeId, 2, 9), stockEvent(storeId, 3, 7));
    // The consumer group joins on first use; after that, projection takes milliseconds.
    await waitFor(async () => (await availableAt(storeId)) === 7, 30_000);

    await publish(stockEvent(storeId, 2, 9));
    const startedAt = Date.now();
    await publish(stockEvent(storeId, 4, 6));
    await waitFor(async () => (await availableAt(storeId)) === 6, 5_000);

    expect(Date.now() - startedAt).toBeLessThan(5_000);
  }, 60_000);
});
