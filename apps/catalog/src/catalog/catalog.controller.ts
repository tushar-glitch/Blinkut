import type { StoreProductsResponse } from '@blinkut/contracts';
import { Controller, Get, Param } from '@nestjs/common';
import { CatalogService } from './catalog.service.js';

@Controller('api/stores')
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get(':storeId/products')
  storeProducts(@Param('storeId') storeId: string): Promise<StoreProductsResponse> {
    return this.catalog.storeProducts(storeId);
  }
}
