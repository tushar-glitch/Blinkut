import { randomUUID } from 'node:crypto';
import { createLogger } from '@blinkut/platform';
import pg from 'pg';
import { inject } from 'vitest';
import { createRedis, type Redis } from './redis.js';
import './vitest-global-setup.js';

export interface TestPostgres {
  url: string;
  stop: () => Promise<void>;
}

// A fresh database on the run's shared Postgres server, so test files never see each other's rows.
export async function startTestPostgres(): Promise<TestPostgres> {
  const serverUrl = inject('postgresUrl');
  const name = `test_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  return { url: url.toString(), stop: () => Promise.resolve() };
}

export function testKafkaBrokers(): string[] {
  return [inject('kafkaBrokers')];
}

export interface TestRedis {
  redis: Redis;
  stop: () => Promise<void>;
}

// A connected client to the run's shared Redis; tests keep their keys apart by unique ids.
export async function startTestRedis(): Promise<TestRedis> {
  const redis = createRedis(inject('redisUrl'), createLogger('test', { level: 'silent' }));
  await redis.connect();
  return {
    redis,
    stop: async () => {
      if (redis.isOpen) await redis.close();
    },
  };
}
