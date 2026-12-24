import type { KafkaJS } from '@confluentinc/kafka-javascript';
import { Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { sql, type ColumnType, type Kysely } from 'kysely';
import { createKafka } from './kafka.js';
import { counter, gauge } from './metrics.js';
import { Poller } from './poller.js';

const BATCH_SIZE = 500;

const publishedEvents = counter('outbox_events_published_total', 'Outbox events published', [
  'schema',
]);
// How far publishing is behind: the age of the oldest event still waiting.
const backlogAge = gauge(
  'outbox_oldest_unpublished_seconds',
  'Age of the oldest unpublished outbox event',
  ['schema'],
);
// Partitions bound consumer parallelism; changing the count later remaps keys, so start generous.
export const TOPIC_PARTITIONS = 12;

export interface OutboxTable {
  position: ColumnType<string, never, never>;
  event_id: string;
  topic: string;
  message_key: string;
  aggregate_version: number;
  event_type: string;
  envelope: ColumnType<unknown, string, never>;
  created_at: ColumnType<Date, never, never>;
  published_at: ColumnType<Date | null, null | undefined, Date | null>;
}

// Writers of one aggregate serialise on that aggregate's row lock, so each later write takes its
// identity value after the earlier one committed: per-aggregate position order is commit order.
export async function createOutboxTable(db: Kysely<unknown>, schema: string): Promise<void> {
  await sql`
    CREATE TABLE ${sql.id(schema, 'outbox')} (
      position          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      event_id          uuid        NOT NULL UNIQUE,
      topic             text        NOT NULL,
      message_key       text        NOT NULL,
      aggregate_version integer     NOT NULL,
      event_type        text        NOT NULL,
      envelope          jsonb       NOT NULL,
      created_at        timestamptz NOT NULL DEFAULT now(),
      published_at      timestamptz,
      UNIQUE (message_key, aggregate_version)
    )
  `.execute(db);
  await sql`
    CREATE INDEX outbox_unpublished_idx ON ${sql.id(schema, 'outbox')} (position)
    WHERE published_at IS NULL
  `.execute(db);
}

export interface OutboxRelayOptions<DB> {
  db: Kysely<DB>;
  schema: string;
  topics: string[];
  brokers: string[];
  // 0 turns the relay off.
  intervalMs: number;
}

// Publishes a schema's outbox rows in commit order, at least once: a crash between publish and
// mark means the batch is sent again, which consumers absorb by event id and aggregate version.
export class OutboxRelay<DB> implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(OutboxRelay.name);
  private readonly kafka: KafkaJS.Kafka;
  private readonly producer: KafkaJS.Producer;
  private readonly poller: Poller;
  private connected = false;

  constructor(private readonly options: OutboxRelayOptions<DB>) {
    this.kafka = createKafka(options.brokers);
    this.producer = this.kafka.producer({
      kafkaJS: { idempotent: true, acks: -1 },
      'message.timeout.ms': 10_000,
    });
    this.poller = new Poller(options.intervalMs, () => this.drain(), this.logger);
  }

  async onApplicationBootstrap(): Promise<void> {
    if (this.options.intervalMs === 0) return;
    await this.connect();
    this.poller.start();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.poller.stop();
    await this.disconnect();
  }

  async connect(): Promise<void> {
    const admin = this.kafka.admin();
    await admin.connect();
    try {
      await admin.createTopics({
        topics: this.options.topics.map((topic) => ({ topic, numPartitions: TOPIC_PARTITIONS })),
      });
    } finally {
      await admin.disconnect();
    }
    await this.producer.connect();
    this.connected = true;
  }

  async disconnect(): Promise<void> {
    if (this.connected) await this.producer.disconnect();
    this.connected = false;
  }

  async drain(): Promise<number> {
    let total = 0;
    let published: number;
    do {
      published = await this.publishBatch();
      total += published;
    } while (published === BATCH_SIZE && !this.poller.stopping);
    await this.measureBacklog();
    return total;
  }

  private async measureBacklog(): Promise<void> {
    const { rows } = await sql<{ age: number | null }>`
      SELECT extract(epoch FROM now() - min(created_at))::float AS age
      FROM ${sql.id(this.options.schema, 'outbox')} WHERE published_at IS NULL
    `.execute(this.options.db);
    backlogAge.labels(this.options.schema).set(rows[0]?.age ?? 0);
  }

  private publishBatch(): Promise<number> {
    const outbox = sql.id(this.options.schema, 'outbox');
    return this.options.db.transaction().execute(async (trx) => {
      // One relay at a time keeps per-key order; the others find the lock taken and idle.
      const { rows: lock } = await sql<{ acquired: boolean }>`
        SELECT pg_try_advisory_xact_lock(hashtext(${`${this.options.schema}.outbox-relay`})) AS acquired
      `.execute(trx);
      if (!lock[0]?.acquired) return 0;

      const { rows } = await sql<{
        position: string;
        topic: string;
        message_key: string;
        envelope: unknown;
      }>`
        SELECT position, topic, message_key, envelope FROM ${outbox}
        WHERE published_at IS NULL ORDER BY position LIMIT ${BATCH_SIZE}
      `.execute(trx);
      if (rows.length === 0) return 0;

      const byTopic = Map.groupBy(rows, (row) => row.topic);
      await this.producer.sendBatch({
        topicMessages: [...byTopic].map(([topic, messages]) => ({
          topic,
          messages: messages.map((row) => ({
            key: row.message_key,
            value: JSON.stringify(row.envelope),
          })),
        })),
      });

      const positions = rows.map((row) => row.position);
      await sql`
        UPDATE ${outbox} SET published_at = now() WHERE position = ANY(${positions}::bigint[])
      `.execute(trx);
      publishedEvents.labels(this.options.schema).inc(rows.length);
      return rows.length;
    });
  }
}
