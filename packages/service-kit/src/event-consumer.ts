import { Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import type { KafkaJS } from '@confluentinc/kafka-javascript';
import { createKafka } from './kafka.js';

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
        try {
          await this.options.handle(message.value);
        } catch (error) {
          this.logger.error(error);
          throw error;
        }
      },
    });
    this.logger.log(`${this.options.groupId} consuming ${this.options.topic}`);
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.options.enabled) await this.consumer.disconnect();
  }
}
