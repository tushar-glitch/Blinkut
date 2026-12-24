import { inventoryEventSchema, type InventoryEvent } from '@blinkut/contracts';
import { runWithCorrelation } from '@blinkut/platform';
import { histogram } from '@blinkut/service-kit';
import { Injectable, Logger } from '@nestjs/common';
import { StoreProductsCache } from '../catalog/store-products-cache.js';
import { StockProjection } from './stock-projection.js';

export const PROJECTOR_GROUP_ID = 'catalog-stock-projector';

// From the inventory change to the catalog showing it: the read model's freshness.
const projectionLag = histogram(
  'catalog_projection_lag_seconds',
  'Time from an inventory change to its projection',
  [],
  [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30],
);

function parseEvent(value: Buffer | null): InventoryEvent | null {
  try {
    const parsed = inventoryEventSchema.safeParse(JSON.parse(value?.toString() ?? ''));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

// Applies inventory events to the read model and drops the store's cached response. Redelivery is
// harmless: StockProjection only moves a row forward in version.
@Injectable()
export class StockProjector {
  private readonly logger = new Logger(StockProjector.name);

  constructor(
    private readonly projection: StockProjection,
    private readonly cache: StoreProductsCache,
  ) {}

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
    if (changed) {
      await this.cache.invalidate(event.payload.storeId);
      projectionLag.observe((Date.now() - Date.parse(event.occurredAt)) / 1000);
    }
  }
}
