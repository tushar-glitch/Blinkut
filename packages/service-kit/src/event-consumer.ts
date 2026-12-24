import { setTimeout as sleep } from 'node:timers/promises';
import { deadLetterTopicOf } from '@blinkut/contracts';
import type { KafkaJS } from '@confluentinc/kafka-javascript';
import { Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { createKafka } from './kafka.js';
import { counter, histogram } from './metrics.js';
import { TOPIC_PARTITIONS } from './outbox.js';

const consumed = counter('events_consumed_total', 'Events handled, by consumer group and outcome', [
  'group',
  'outcome',
]);
const handleDuration = histogram(
  'event_handle_duration_seconds',
  'Time to handle one event',
  ['group'],
  [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1],
);

const MAX_BACKOFF_MS = 5000;

// A message that can never be handled (unreadable, or not a valid event). It is moved to the
// dead-letter topic at once instead of blocking its partition.
export class PoisonMessageError extends Error {}

export interface EventConsumerOptions {
  brokers: string[];
  groupId: string;
  topic: string;
  enabled: boolean;
  // Must be idempotent: a message can be handled again after a crash or a retry.
  handle: (value: Buffer | null) => Promise<void>;
}

// Offsets commit only after a message is handled, so delivery is at least once. Messages for one
// key share a partition, so per-partition concurrency never reorders an aggregate.
//
// Failures are split by kind. A transient one (the database is down) is retried with backoff,
// holding the partition: skipping an order.confirmed to keep going would be worse than waiting.
// A poison message goes to `<topic>.dlq` with why and where it came from, and consumption moves on.
export class EventConsumer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(EventConsumer.name);
  private readonly kafka: KafkaJS.Kafka;
  private readonly consumer: KafkaJS.Consumer;
  private readonly deadLetters: KafkaJS.Producer;
  private stopping = false;

  constructor(private readonly options: EventConsumerOptions) {
    this.kafka = createKafka(options.brokers);
    this.consumer = this.kafka.consumer({
      kafkaJS: { groupId: options.groupId, fromBeginning: true },
    });
    this.deadLetters = this.kafka.producer({ kafkaJS: { idempotent: true, acks: -1 } });
  }

  async onApplicationBootstrap(): Promise<void> {
    if (!this.options.enabled) return;
    const admin = this.kafka.admin();
    await admin.connect();
    try {
      await admin.createTopics({
        // The source topic too: on a fresh broker the consumer can start before any producer, and
        // subscribing to a topic that does not exist yet leaves the group dead.
        topics: [
          { topic: this.options.topic, numPartitions: TOPIC_PARTITIONS },
          { topic: deadLetterTopicOf(this.options.topic), numPartitions: 1 },
        ],
      });
    } finally {
      await admin.disconnect();
    }
    await this.deadLetters.connect();
    await this.consumer.connect();
    await this.consumer.subscribe({ topics: [this.options.topic] });
    await this.consumer.run({
      partitionsConsumedConcurrently: 4,
      eachMessage: ({ partition, message }) => this.process(partition, message),
    });
    this.logger.log(`${this.options.groupId} consuming ${this.options.topic}`);
  }

  async onApplicationShutdown(): Promise<void> {
    if (!this.options.enabled) return;
    this.stopping = true;
    await this.consumer.disconnect();
    await this.deadLetters.disconnect();
  }

  private async process(partition: number, message: KafkaJS.EachMessagePayload['message']) {
    const { groupId } = this.options;
    for (let attempt = 1; ; attempt++) {
      const stop = handleDuration.labels(groupId).startTimer();
      try {
        await this.options.handle(message.value);
        consumed.labels(groupId, 'ok').inc();
        return;
      } catch (error) {
        if (error instanceof PoisonMessageError) {
          await this.deadLetter(partition, message, error.message);
          consumed.labels(groupId, 'dead_lettered').inc();
          return;
        }
        consumed.labels(groupId, 'error').inc();
        this.logger.error(
          `${groupId} failed at offset ${message.offset} (attempt ${String(attempt)}): ${String(error)}`,
        );
        // Hand the message back to the client so the offset is not committed on shutdown.
        if (this.stopping) throw error;
        await sleep(Math.min(100 * 2 ** attempt, MAX_BACKOFF_MS));
      } finally {
        stop();
      }
    }
  }

  private async deadLetter(
    partition: number,
    message: KafkaJS.EachMessagePayload['message'],
    reason: string,
  ): Promise<void> {
    this.logger.warn(`${this.options.groupId} dead-lettered offset ${message.offset}: ${reason}`);
    await this.deadLetters.send({
      topic: deadLetterTopicOf(this.options.topic),
      messages: [
        {
          key: message.key ?? null,
          value: message.value,
          headers: {
            'dlq-reason': reason,
            'dlq-group': this.options.groupId,
            'dlq-source-topic': this.options.topic,
            'dlq-source-partition': String(partition),
            'dlq-source-offset': message.offset,
          },
        },
      ],
    });
  }
}
