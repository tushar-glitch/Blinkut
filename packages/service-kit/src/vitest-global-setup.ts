import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer } from '@testcontainers/redis';
import { RedpandaContainer } from '@testcontainers/redpanda';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    postgresUrl: string;
    kafkaBrokers: string;
    redisUrl: string;
  }
}

// One container of each kind for the whole run; each test file still gets its own database.
// Same major versions as production: correctness tests must never run against lookalikes.
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const [postgres, redpanda, redis] = await Promise.all([
    // Durability off makes commits fast on Docker Desktop's slow fsync; locking is unchanged.
    new PostgreSqlContainer('postgres:19.0-alpine')
      .withCommand(['postgres', '-c', 'fsync=off', '-c', 'synchronous_commit=off'])
      .start(),
    new RedpandaContainer('redpandadata/redpanda:v26.3.2').start(),
    new RedisContainer('redis:8.12.2-alpine').start(),
  ]);
  project.provide('postgresUrl', postgres.getConnectionUri());
  project.provide('kafkaBrokers', redpanda.getBootstrapServers());
  project.provide('redisUrl', redis.getConnectionUrl());
  return async () => {
    await Promise.all([postgres.stop(), redpanda.stop(), redis.stop()]);
  };
}
