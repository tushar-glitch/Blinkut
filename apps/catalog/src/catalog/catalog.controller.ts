import type { StoreProductsResponse } from '@blinkut/contracts';
import { Controller, Get, Header, Param } from '@nestjs/common';
import { CatalogService } from './catalog.service.js';

@Controller('api/stores')
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get(':storeId/products')
  // Lets a gateway or CDN absorb bursts; one second is within the freshness the read model promises.
  @Header('Cache-Control', 'public, max-age=1')
  storeProducts(@Param('storeId') storeId: string): Promise<StoreProductsResponse> {
    return this.catalog.storeProducts(storeId);
  }
}
