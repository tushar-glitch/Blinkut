import type { Selectable } from 'kysely';

export interface StoreProductsTable {
  store_id: string;
  product_id: string;
  available: number;
  reserved: number;
  version: number;
  updated_at: Date;
}

export interface StoresTable {
  store_id: string;
  lat: number;
  lng: number;
}

export interface CatalogDatabase {
  store_products: StoreProductsTable;
  stores: StoresTable;
}

export type StoreProductRow = Selectable<StoreProductsTable>;
