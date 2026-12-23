import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { inject } from 'vitest';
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

export function testRedisUrl(): string {
  return inject('redisUrl');
}
