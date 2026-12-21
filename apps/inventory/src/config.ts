import { z } from 'zod';

export const inventoryConfigSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3001),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

export type InventoryConfig = z.infer<typeof inventoryConfigSchema>;
