import type { StoreProductsResponse } from '@blinkut/contracts';
import { REDIS, type Redis } from '@blinkut/service-kit';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { CATALOG_CONFIG, type CatalogConfig } from '../config.js';

const keyOf = (storeId: string) => `catalog:store-products:v1:${storeId}`;

// The projector deletes a store's entry after each change, so a hit is current. The one gap is a
// read that loaded just before the change and writes back after the delete: the TTL bounds it.
@Injectable()
export class StoreProductsCache {
  private readonly logger = new Logger(StoreProductsCache.name);

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CATALOG_CONFIG) private readonly config: Pick<CatalogConfig, 'CATALOG_CACHE_TTL_MS'>,
  ) {}

  async get(storeId: string): Promise<StoreProductsResponse | null> {
    try {
      const value = await this.redis.get(keyOf(storeId));
      return value ? (JSON.parse(value) as StoreProductsResponse) : null;
    } catch {
      return null;
    }
  }

  async set(storeId: string, value: StoreProductsResponse): Promise<void> {
    try {
      await this.redis.set(keyOf(storeId), JSON.stringify(value), {
        expiration: { type: 'PX', value: this.config.CATALOG_CACHE_TTL_MS },
      });
    } catch {
      // A miss next time is the only consequence.
    }
  }

  async invalidate(storeId: string): Promise<void> {
    try {
      await this.redis.del(keyOf(storeId));
    } catch (error) {
      this.logger.warn(
        `could not invalidate ${storeId}; stale for up to the TTL: ${String(error)}`,
      );
    }
  }
}
