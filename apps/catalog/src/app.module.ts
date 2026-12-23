import { HealthController, ProblemFilter } from '@blinkut/service-kit';
import { Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { REDIS, type Redis } from './cache/redis.js';
import { CatalogController } from './catalog/catalog.controller.js';
import { CatalogService } from './catalog/catalog.service.js';
import { StoreProductsCache } from './catalog/store-products-cache.js';
import { CATALOG_CONFIG, type CatalogConfig } from './config.js';
import { DATABASE, type CatalogDb } from './database/database.js';
import { StockProjection } from './projection/stock-projection.js';
import { StockProjector } from './projection/stock-projector.js';

export interface AppDependencies {
  config: CatalogConfig;
  db: CatalogDb;
  redis: Redis;
}

@Module({})
export class AppModule {
  static forRoot({ config, db, redis }: AppDependencies): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController, CatalogController],
      providers: [
        { provide: CATALOG_CONFIG, useValue: config },
        { provide: DATABASE, useValue: db },
        { provide: REDIS, useValue: redis },
        { provide: APP_FILTER, useClass: ProblemFilter },
        CatalogService,
        StoreProductsCache,
        StockProjection,
        StockProjector,
      ],
    };
  }
}
