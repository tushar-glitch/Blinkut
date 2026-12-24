import type {
  NearestStoresQuery,
  NearestStoresResponse,
  StoreProductsResponse,
} from '@blinkut/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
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

  // Haversine over every in-stock store for the product, straight from the read model.
  // ponytail: full scan of the product's in-stock stores (500 at most here); a PostGIS or geohash
  // index when the store count grows by orders of magnitude.
  async nearestStores(
    productId: string,
    { lat, lng, limit }: NearestStoresQuery,
  ): Promise<NearestStoresResponse> {
    const distanceKm = sql<number>`6371 * 2 * asin(sqrt(
      power(sin(radians(stores.lat - ${lat}) / 2), 2) +
      cos(radians(${lat})) * cos(radians(stores.lat)) * power(sin(radians(stores.lng - ${lng}) / 2), 2)
    ))`;
    const rows = await this.db
      .selectFrom('store_products')
      .innerJoin('stores', 'stores.store_id', 'store_products.store_id')
      .select(['store_products.store_id', 'store_products.available', distanceKm.as('distance_km')])
      .where('store_products.product_id', '=', productId)
      .where('store_products.available', '>', 0)
      .orderBy('distance_km')
      .limit(limit)
      .execute();
    return {
      product_id: productId,
      stores: rows.map((row) => ({
        store_id: row.store_id,
        distance_km: Math.round(row.distance_km * 10) / 10,
        available: row.available,
      })),
    };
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
