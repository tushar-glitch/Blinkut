import {
  nearestStoresQuerySchema,
  type NearestStoresQuery,
  type NearestStoresResponse,
  type StoreProductsResponse,
} from '@blinkut/contracts';
import { ZodValidationPipe } from '@blinkut/service-kit';
import { Controller, Get, Header, Param, Query } from '@nestjs/common';
import { CatalogService } from './catalog.service.js';

@Controller('api')
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get('stores/:storeId/products')
  // Lets a gateway or CDN absorb bursts; one second is within the freshness the read model promises.
  @Header('Cache-Control', 'public, max-age=1')
  storeProducts(@Param('storeId') storeId: string): Promise<StoreProductsResponse> {
    return this.catalog.storeProducts(storeId);
  }

  @Get('products/:productId/nearest-stores')
  @Header('Cache-Control', 'public, max-age=1')
  nearestStores(
    @Param('productId') productId: string,
    @Query(new ZodValidationPipe(nearestStoresQuerySchema)) query: NearestStoresQuery,
  ): Promise<NearestStoresResponse> {
    return this.catalog.nearestStores(productId, query);
  }
}
