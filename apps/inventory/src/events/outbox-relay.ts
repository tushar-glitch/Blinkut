import { INVENTORY_EVENTS_TOPIC } from '@blinkut/contracts';
import { KafkaJS } from '@confluentinc/kafka-javascript';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { sql } from 'kysely';
import { INVENTORY_CONFIG, type InventoryConfig } from '../config.js';
import { DATABASE, type InventoryDb } from '../database/database.js';
import { Poller } from '../infrastructure/poller.js';

const BATCH_SIZE = 500;
// Partitions bound consumer parallelism; changing the count later remaps keys, so start generous.
const TOPIC_PARTITIONS = 12;

export type OutboxRelayConfig = Pick<InventoryConfig, 'KAFKA_BROKERS' | 'OUTBOX_RELAY_INTERVAL_MS'>;

// Publishes outbox rows in commit order, at least once: a crash between publish and mark means
// the batch is sent again, which consumers absorb by event id and aggregate version.
@Injectable()
export class OutboxRelay implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(OutboxRelay.name);
  private readonly kafka: KafkaJS.Kafka;
  private readonly producer: KafkaJS.Producer;
  private readonly poller: Poller;

  constructor(
    @Inject(DATABASE) private readonly db: InventoryDb,
    @Inject(INVENTORY_CONFIG) private readonly config: OutboxRelayConfig,
  ) {
    this.kafka = new KafkaJS.Kafka({
      kafkaJS: { brokers: config.KAFKA_BROKERS, logLevel: KafkaJS.logLevel.ERROR },
    });
    this.producer = this.kafka.producer({
      kafkaJS: { idempotent: true, acks: -1 },
      'message.timeout.ms': 10_000,
    });
    this.poller = new Poller(config.OUTBOX_RELAY_INTERVAL_MS, () => this.drain(), this.logger);
  }

  async onApplicationBootstrap(): Promise<void> {
    if (this.config.OUTBOX_RELAY_INTERVAL_MS === 0) return;
    await this.connect();
    this.poller.start();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.poller.stop();
    await this.producer.disconnect();
  }

  async connect(): Promise<void> {
    const admin = this.kafka.admin();
    await admin.connect();
    try {
      await admin.createTopics({
        topics: [{ topic: INVENTORY_EVENTS_TOPIC, numPartitions: TOPIC_PARTITIONS }],
      });
    } finally {
      await admin.disconnect();
    }
    await this.producer.connect();
  }

  disconnect(): Promise<void> {
    return this.producer.disconnect();
  }

  async drain(): Promise<number> {
    let total = 0;
    let published: number;
    do {
      published = await this.publishBatch();
      total += published;
    } while (published === BATCH_SIZE && !this.poller.stopping);
    return total;
  }

  private publishBatch(): Promise<number> {
    return this.db.transaction().execute(async (trx) => {
      // One relay at a time keeps per-key order; the others find the lock taken and idle.
      const { rows } = await sql<{ acquired: boolean }>`
        SELECT pg_try_advisory_xact_lock(hashtext('inventory.outbox-relay')) AS acquired
      `.execute(trx);
      if (!rows[0]?.acquired) return 0;

      const batch = await trx
        .selectFrom('outbox')
        .select(['position', 'topic', 'message_key', 'envelope'])
        .where('published_at', 'is', null)
        .orderBy('position')
        .limit(BATCH_SIZE)
        .execute();
      if (batch.length === 0) return 0;

      const byTopic = Map.groupBy(batch, (row) => row.topic);
      await this.producer.sendBatch({
        topicMessages: [...byTopic].map(([topic, rows]) => ({
          topic,
          messages: rows.map((row) => ({
            key: row.message_key,
            value: JSON.stringify(row.envelope),
          })),
        })),
      });

      await trx
        .updateTable('outbox')
        .set({ published_at: sql<Date>`now()` })
        .where(
          'position',
          'in',
          batch.map((row) => row.position),
        )
        .execute();
      return batch.length;
    });
  }
}
