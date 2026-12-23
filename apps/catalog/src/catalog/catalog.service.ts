import type { StoreProductsResponse } from '@blinkut/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { DATABASE, type CatalogDb } from '../database/database.js';

@Injectable()
export class CatalogService {
  constructor(@Inject(DATABASE) private readonly db: CatalogDb) {}

  async storeProducts(storeId: string): Promise<StoreProductsResponse> {
    const rows = await this.db
      .selectFrom('store_products')
      .select(['product_id', 'available', 'updated_at'])
      .where('store_id', '=', storeId)
      .orderBy('product_id')
      .execute();
    return {
      store_id: storeId,
      products: rows.map((row) => ({
        product_id: row.product_id,
        available: row.available,
        in_stock: row.available > 0,
        updated_at: row.updated_at.toISOString(),
      })),
    };
  }
}
