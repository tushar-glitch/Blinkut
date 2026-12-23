import type { InventoryEvent } from '@blinkut/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { DATABASE, type CatalogDb } from '../database/database.js';

@Injectable()
export class StockProjection {
  constructor(@Inject(DATABASE) private readonly db: CatalogDb) {}

  // Every inventory event carries the full stock level, so applying one is a guarded overwrite:
  // false means a newer (or the same) version was already projected and nothing changed.
  async apply(event: InventoryEvent): Promise<boolean> {
    const { storeId, productId, stock } = event.payload;
    const result = await this.db
      .insertInto('store_products')
      .values({
        store_id: storeId,
        product_id: productId,
        available: stock.available,
        reserved: stock.reserved,
        version: event.aggregateVersion,
        updated_at: new Date(event.occurredAt),
      })
      .onConflict((oc) =>
        oc
          .columns(['store_id', 'product_id'])
          .doUpdateSet((eb) => ({
            available: eb.ref('excluded.available'),
            reserved: eb.ref('excluded.reserved'),
            version: eb.ref('excluded.version'),
            updated_at: eb.ref('excluded.updated_at'),
          }))
          .where('store_products.version', '<', (eb) => eb.ref('excluded.version')),
      )
      .executeTakeFirst();
    return result.numInsertedOrUpdatedRows === 1n;
  }
}
