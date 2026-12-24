import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { EventConsumer, PoisonMessageError } from '@blinkut/service-kit';
import { startTestPostgres, testKafkaBrokers } from '@blinkut/service-kit/testing';
import { KafkaJS } from '@confluentinc/kafka-javascript';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listDeadLetters, redriveDeadLetters } from './dead-letters.js';
import { rebuildCatalog, replayOutbox } from './replay.js';

const run = promisify(execFile);

async function waitFor(check: () => boolean, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe('dead letters', () => {
  const brokers = testKafkaBrokers();
  const topic = `test-events-${randomUUID()}`;
  const handled: string[] = [];
  let healthy = false;
  let consumer: EventConsumer;
  let producer: KafkaJS.Producer;

  beforeAll(async () => {
    const kafka = new KafkaJS.Kafka({ kafkaJS: { brokers, logLevel: KafkaJS.logLevel.ERROR } });
    const admin = kafka.admin();
    await admin.connect();
    await admin.createTopics({ topics: [{ topic, numPartitions: 1 }] });
    await admin.disconnect();
    producer = kafka.producer();
    await producer.connect();
    // Rejects "poison" until the "fix" is deployed, like a handler with a bug.
    consumer = new EventConsumer({
      brokers,
      groupId: `test-${randomUUID()}`,
      topic,
      enabled: true,
      handle: (value) => {
        const text = value?.toString() ?? '';
        if (text === 'poison' && !healthy) throw new PoisonMessageError('cannot read this');
        handled.push(text);
        return Promise.resolve();
      },
    });
    await consumer.onApplicationBootstrap();
  }, 120_000);

  afterAll(async () => {
    await producer.disconnect();
    await consumer.onApplicationShutdown();
  });

  it('parks a poison message with its reason and keeps consuming, then redrives it', async () => {
    await producer.send({
      topic,
      messages: [{ value: 'good-1' }, { value: 'poison' }, { value: 'good-2' }],
    });
    await waitFor(() => handled.includes('good-2'));
    expect(handled).toEqual(['good-1', 'good-2']);

    const letters = await listDeadLetters(brokers, topic);
    expect(letters).toHaveLength(1);
    expect(letters[0]).toMatchObject({ value: 'poison', reason: 'cannot read this' });

    healthy = true;
    expect(await redriveDeadLetters(brokers, topic)).toBe(1);
    await waitFor(() => handled.includes('poison'));
    expect(await redriveDeadLetters(brokers, topic)).toBe(0);
  }, 90_000);
});

describe('outbox replay', () => {
  let db: pg.Pool;

  beforeAll(async () => {
    const { url } = await startTestPostgres();
    const env = {
      ...process.env,
      DATABASE_URL: url,
      JWT_SECRET: 'x'.repeat(32),
      INTERNAL_API_TOKEN: 'x'.repeat(32),
      LOG_LEVEL: 'error',
    };
    for (const app of ['inventory', 'catalog']) {
      await run(
        process.execPath,
        [resolve(import.meta.dirname, `../../../${app}/dist/database/migrate.js`)],
        { env },
      );
    }
    db = new pg.Pool({ connectionString: url });
    for (let version = 1; version <= 3; version++) {
      await db.query(
        `INSERT INTO inventory.outbox (event_id, topic, message_key, aggregate_version, event_type, envelope, published_at)
         VALUES ($1, 'inventory.events.v1', 's:p', $2, 'inventory.stock-adjusted', '{}', now())`,
        [randomUUID(), version],
      );
    }
    await db.query(`INSERT INTO catalog.store_products VALUES ('s', 'p', 1, 0, 3, now())`);
  }, 120_000);

  afterAll(async () => {
    await db.end();
  });

  const unpublished = async () =>
    (
      await db.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM inventory.outbox WHERE published_at IS NULL',
      )
    ).rows[0]?.n;

  it('queues events from a position for republishing', async () => {
    const { rows } = await db.query<{ position: string }>(
      'SELECT position FROM inventory.outbox ORDER BY position',
    );
    expect(await replayOutbox(db, 'inventory', Number(rows[1]?.position))).toBe(2);
    expect(await unpublished()).toBe(2);
  });

  it('rebuilds the catalog: empty read model, every event queued again', async () => {
    expect(await rebuildCatalog(db)).toBe(1);
    expect(await unpublished()).toBe(3);
    const { rows } = await db.query('SELECT * FROM catalog.store_products');
    expect(rows).toHaveLength(0);
  });
});
