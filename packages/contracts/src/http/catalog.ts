import { z } from 'zod';

export const storeProductSchema = z.object({
  product_id: z.string(),
  available: z.int().nonnegative(),
  in_stock: z.boolean(),
  updated_at: z.iso.datetime(),
});

export const storeProductsResponseSchema = z.object({
  store_id: z.string(),
  products: z.array(storeProductSchema),
});

export type StoreProduct = z.infer<typeof storeProductSchema>;
export type StoreProductsResponse = z.infer<typeof storeProductsResponseSchema>;

export const nearestStoresQuerySchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  limit: z.coerce.number().int().min(1).max(20).default(5),
});

export const nearestStoreSchema = z.object({
  store_id: z.string(),
  distance_km: z.number().nonnegative(),
  available: z.int().positive(),
});

export const nearestStoresResponseSchema = z.object({
  product_id: z.string(),
  stores: z.array(nearestStoreSchema),
});

export type NearestStoresQuery = z.infer<typeof nearestStoresQuerySchema>;
export type NearestStoresResponse = z.infer<typeof nearestStoresResponseSchema>;
