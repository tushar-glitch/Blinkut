import type { Selectable } from 'kysely';

export interface StoreProductsTable {
  store_id: string;
  product_id: string;
  available: number;
  reserved: number;
  version: number;
  updated_at: Date;
}

export interface CatalogDatabase {
  store_products: StoreProductsTable;
}

export type StoreProductRow = Selectable<StoreProductsTable>;
