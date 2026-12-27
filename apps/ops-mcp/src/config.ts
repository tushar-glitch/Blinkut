import { z } from 'zod';

export const opsConfigSchema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  PROMETHEUS_URL: z.url().default('http://localhost:9090'),
  LOKI_URL: z.url().default('http://localhost:3100'),
});

export type OpsConfig = z.infer<typeof opsConfigSchema>;
