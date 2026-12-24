import { Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import type { KafkaJS } from '@confluentinc/kafka-javascript';
import { createKafka } from './kafka.js';
import { counter, histogram } from './metrics.js';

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

export interface EventConsumerOptions {
  brokers: string[];
  groupId: string;
  topic: string;
  enabled: boolean;
  // Throwing leaves the offset uncommitted, so the message is retried: handlers must be idempotent.
  handle: (value: Buffer | null) => Promise<void>;
}

// Offsets commit only after `handle` resolves, so delivery is at least once. Messages for one key
// share a partition, so per-partition concurrency never reorders an aggregate.
export class EventConsumer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(EventConsumer.name);
  private readonly consumer: KafkaJS.Consumer;

  constructor(private readonly options: EventConsumerOptions) {
    this.consumer = createKafka(options.brokers).consumer({
      kafkaJS: { groupId: options.groupId, fromBeginning: true },
    });
  }

  async onApplicationBootstrap(): Promise<void> {
    if (!this.options.enabled) return;
    await this.consumer.connect();
    await this.consumer.subscribe({ topics: [this.options.topic] });
    await this.consumer.run({
      partitionsConsumedConcurrently: 4,
      eachMessage: async ({ message }) => {
        const stop = handleDuration.labels(this.options.groupId).startTimer();
        try {
          await this.options.handle(message.value);
          consumed.labels(this.options.groupId, 'ok').inc();
        } catch (error) {
          consumed.labels(this.options.groupId, 'error').inc();
          this.logger.error(error);
          throw error;
        } finally {
          stop();
        }
      },
    });
    this.logger.log(`${this.options.groupId} consuming ${this.options.topic}`);
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.options.enabled) await this.consumer.disconnect();
  }
}
