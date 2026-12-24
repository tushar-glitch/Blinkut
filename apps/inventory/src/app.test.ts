import { createLogger } from '@blinkut/platform';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { startTestRedis, type TestRedis } from '@blinkut/service-kit/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { createDatabase } from './database/database.js';
import { testConfig } from './testing/config.js';

// No query runs in these tests; the pool never opens a connection.
const config = testConfig();
const db = createDatabase({ url: config.DATABASE_URL, poolMax: 1 });

describe('inventory app', () => {
  const lines: Record<string, unknown>[] = [];
  let app: NestFastifyApplication;

  let testRedis: TestRedis;

  beforeAll(async () => {
    testRedis = await startTestRedis();
    const logger = createLogger('inventory', {
      destination: {
        write: (line: string) => {
          lines.push(JSON.parse(line) as Record<string, unknown>);
        },
      },
    });
    app = await createApp(logger, { config, db, redis: testRedis.redis });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
    await testRedis.stop();
    await db.destroy();
  });

  it('reports health', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('echoes a safe correlation id and stamps it on request logs', async () => {
    // Not /health: health checks are left out of request logs.
    const res = await app.inject({
      method: 'GET',
      url: '/nope',
      headers: { 'x-correlation-id': 'corr-abc' },
    });
    expect(res.headers['x-correlation-id']).toBe('corr-abc');
    expect(lines.some((line) => line.correlationId === 'corr-abc')).toBe(true);
  });

  it('replaces an unsafe correlation id with a generated one', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { 'x-correlation-id': 'bad id with spaces' },
    });
    expect(res.headers['x-correlation-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('renders unknown routes as problem details', async () => {
    const res = await app.inject({ method: 'GET', url: '/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.json()).toMatchObject({ status: 404, code: 'NOT_FOUND', title: 'Not Found' });
  });

  it('hides the eval hook unless it is enabled', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/eval/setup', payload: {} });
    expect(res.statusCode).toBe(404);
  });

  it('exposes Prometheus metrics, including request durations by route', async () => {
    await app.inject({ method: 'GET', url: '/nope' });
    const res = await app.inject({ method: 'GET', url: '/metrics' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain(
      'http_server_request_duration_seconds_count{method="GET",route="unmatched",status_code="404"}',
    );
    expect(res.body).toContain('process_cpu_seconds_total');
  });
});
