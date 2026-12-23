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
