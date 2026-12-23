import type { StoreProductsResponse } from '@blinkut/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { DATABASE, type CatalogDb } from '../database/database.js';
import { StoreProductsCache } from './store-products-cache.js';

@Injectable()
export class CatalogService {
  // Concurrent misses for one store share a single query instead of stampeding Postgres.
  private readonly loading = new Map<string, Promise<StoreProductsResponse>>();

  constructor(
    @Inject(DATABASE) private readonly db: CatalogDb,
    private readonly cache: StoreProductsCache,
  ) {}

  async storeProducts(storeId: string): Promise<StoreProductsResponse> {
    const cached = await this.cache.get(storeId);
    if (cached) return cached;

    let pending = this.loading.get(storeId);
    if (!pending) {
      pending = this.load(storeId).finally(() => this.loading.delete(storeId));
      this.loading.set(storeId, pending);
    }
    return pending;
  }

  private async load(storeId: string): Promise<StoreProductsResponse> {
    const rows = await this.db
      .selectFrom('store_products')
      .select(['product_id', 'available', 'updated_at'])
      .where('store_id', '=', storeId)
      .orderBy('product_id')
      .execute();
    const response = {
      store_id: storeId,
      products: rows.map((row) => ({
        product_id: row.product_id,
        available: row.available,
        in_stock: row.available > 0,
        updated_at: row.updated_at.toISOString(),
      })),
    };
    await this.cache.set(storeId, response);
    return response;
  }
}
