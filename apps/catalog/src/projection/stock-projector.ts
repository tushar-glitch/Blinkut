import {
  INVENTORY_EVENTS_TOPIC,
  inventoryEventSchema,
  type InventoryEvent,
} from '@blinkut/contracts';
import { runWithCorrelation } from '@blinkut/platform';
import { KafkaJS } from '@confluentinc/kafka-javascript';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { CATALOG_CONFIG, type CatalogConfig } from '../config.js';
import { StoreProductsCache } from '../catalog/store-products-cache.js';
import { StockProjection } from './stock-projection.js';

const GROUP_ID = 'catalog-stock-projector';

function parseEvent(value: Buffer | null): InventoryEvent | null {
  try {
    const parsed = inventoryEventSchema.safeParse(JSON.parse(value?.toString() ?? ''));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

// Consumes inventory events into the read model. Offsets commit only after a message is applied,
// so delivery is at least once and StockProjection's version guard absorbs the repeats.
@Injectable()
export class StockProjector implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(StockProjector.name);
  private readonly consumer: KafkaJS.Consumer;

  constructor(
    private readonly projection: StockProjection,
    private readonly cache: StoreProductsCache,
    @Inject(CATALOG_CONFIG)
    private readonly config: Pick<CatalogConfig, 'KAFKA_BROKERS' | 'PROJECTOR_ENABLED'>,
  ) {
    this.consumer = new KafkaJS.Kafka({
      kafkaJS: { brokers: config.KAFKA_BROKERS, logLevel: KafkaJS.logLevel.ERROR },
    }).consumer({ kafkaJS: { groupId: GROUP_ID, fromBeginning: true } });
  }

  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.PROJECTOR_ENABLED) return;
    await this.consumer.connect();
    await this.consumer.subscribe({ topics: [INVENTORY_EVENTS_TOPIC] });
    // Events for one store-product share a partition, so per-partition concurrency keeps order.
    await this.consumer.run({
      partitionsConsumedConcurrently: 4,
      eachMessage: ({ message }) => this.handle(message.value),
    });
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.config.PROJECTOR_ENABLED) await this.consumer.disconnect();
  }

  async handle(value: Buffer | null): Promise<void> {
    const event = parseEvent(value);
    if (!event) {
      // ponytail: skipped and logged; route to a dead-letter topic once one exists.
      this.logger.error('dropping unreadable inventory event');
      return;
    }
    const changed = await runWithCorrelation(
      { correlationId: event.correlationId, causationId: event.eventId },
      () => this.projection.apply(event),
    );
    if (changed) await this.cache.invalidate(event.payload.storeId);
  }
}
