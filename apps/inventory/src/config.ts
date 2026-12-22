import { z } from 'zod';

export const inventoryConfigSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3001),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),
  RESERVATION_TTL_SECONDS: z.coerce.number().int().positive().default(300),
  JWT_SECRET: z.string().min(32),
});

export const INVENTORY_CONFIG = Symbol('INVENTORY_CONFIG');

export type InventoryConfig = z.infer<typeof inventoryConfigSchema>;
