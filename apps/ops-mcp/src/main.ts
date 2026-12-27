#!/usr/bin/env node
import { loadConfig } from '@blinkut/platform';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { opsConfigSchema } from './config.js';
import { createReadOnlyPool } from './database.js';
import { Loki } from './loki.js';
import { Prometheus } from './prometheus.js';
import { createOpsServer } from './server.js';

const config = loadConfig(opsConfigSchema);
const db = createReadOnlyPool(config.DATABASE_URL);
const server = createOpsServer(
  db,
  new Prometheus(config.PROMETHEUS_URL),
  new Loki(config.LOKI_URL),
);

await server.connect(new StdioServerTransport());
process.once('SIGINT', () => {
  void server.close().finally(() => db.end());
});
