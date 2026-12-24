import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { startTestPostgres } from '@blinkut/service-kit/testing';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createReadOnlyPool } from './database.js';
import { Prometheus } from './prometheus.js';
import { createOpsServer } from './server.js';

const run = promisify(execFile);

// The services' own built migrations, so the tools are tested against the real schemas.
async function migrate(app: string, databaseUrl: string): Promise<void> {
  await run(
    process.execPath,
    [resolve(import.meta.dirname, `../../${app}/dist/database/migrate.js`)],
    {
      env: {
        ...process.env,
        DATABASE_URL: databaseUrl,
        JWT_SECRET: 'x'.repeat(32),
        INTERNAL_API_TOKEN: 'x'.repeat(32),
        PROVIDER_API_KEY: 'x'.repeat(32),
        LOG_LEVEL: 'error',
      },
    },
  );
}

describe('ops MCP server', () => {
  let admin: pg.Pool;
  let readOnly: pg.Pool;
  let prometheus: Server;
  let client: Client;
  const orderId = randomUUID();
  const reservationId = randomUUID();

  beforeAll(async () => {
    const { url } = await startTestPostgres();
    await migrate('inventory', url);
    await migrate('checkout', url);
    admin = new pg.Pool({ connectionString: url });
    readOnly = createReadOnlyPool(url);

    await admin.query(
      `INSERT INTO inventory.stock_items (store_id, product_id, available, reserved, unit_price_minor, updated_at)
       VALUES ('s1', 'p1', 4, 1, 100, now())`,
    );
    await admin.query(
      `INSERT INTO inventory.reservations (id, store_id, product_id, user_id, quantity, status, order_id, expires_at)
       VALUES ($1, 's1', 'p1', 'u1', 1, 'HELD', $2, now() + interval '1 minute')`,
      [reservationId, orderId],
    );
    await admin.query(
      `INSERT INTO checkout.orders (id, user_id, idempotency_key, reservation_id, store_id, product_id,
         quantity, amount_minor, currency, status, created_at)
       VALUES ($1, 'u1', 'k1', $2, 's1', 'p1', 1, 100, 'INR', 'PENDING_PAYMENT', now() - interval '10 minutes')`,
      [orderId, reservationId],
    );
    await admin.query(
      `INSERT INTO checkout.outbox (event_id, topic, message_key, aggregate_version, event_type, envelope)
       VALUES ($1, 'checkout.orders.v1', $2, 1, 'order.placed', $3)`,
      [
        randomUUID(),
        orderId,
        JSON.stringify({ correlationId: 'corr-1', payload: { reservationId } }),
      ],
    );
    await admin.query(
      `INSERT INTO inventory.outbox (event_id, topic, message_key, aggregate_version, event_type, envelope)
       VALUES ($1, 'inventory.events.v1', 's1:p1', 1, 'inventory.reservation-created', $2)`,
      [randomUUID(), JSON.stringify({ correlationId: 'corr-1', payload: { reservationId } })],
    );

    // A Prometheus that reports one healthy service and one with a stuck outbox.
    prometheus = createServer((req, res) => {
      const query = new URL(req.url ?? '', 'http://x').searchParams.get('query') ?? '';
      const result = query.includes('outbox_oldest_unpublished_seconds')
        ? [{ metric: { schema: 'inventory' }, value: [0, '42'] }]
        : query.startsWith('min by (job) (up)')
          ? [{ metric: { job: 'inventory' }, value: [0, '1'] }]
          : [];
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'success', data: { resultType: 'vector', result } }));
    });
    await new Promise<void>((ready) => prometheus.listen(0, '127.0.0.1', ready));
    const port = (prometheus.address() as AddressInfo).port;

    const server = createOpsServer(readOnly, new Prometheus(`http://127.0.0.1:${String(port)}`));
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test', version: '1.0.0' });
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  }, 120_000);

  afterAll(async () => {
    await client.close();
    await Promise.all([admin.end(), readOnly.end()]);
    await new Promise((done) => prometheus.close(done));
  });

  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = await client.callTool({ name, arguments: args });
    const [content] = result.content as { type: string; text: string }[];
    return {
      isError: result.isError === true,
      body: JSON.parse(content?.text ?? 'null') as unknown,
    };
  }

  it('lists its tools', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'events_by_correlation',
      'flash_sale_health',
      'order_trace',
      'promql_query',
      'restock_suggestions',
      'stock_status',
      'stuck_work',
    ]);
  });

  it('summarises health and calls out a stuck outbox', async () => {
    const { body } = await call('flash_sale_health');
    expect(body).toMatchObject({
      services: { inventory: { up: true } },
      outbox_backlog_seconds: { inventory: 42 },
    });
    expect((body as { findings: string[] }).findings.join()).toContain('inventory outbox');
  });

  it('traces an order across checkout and inventory', async () => {
    const { body } = await call('order_trace', { order_id: orderId });
    expect(body).toMatchObject({
      found: true,
      order: { status: 'PENDING_PAYMENT' },
      order_events: [{ event_type: 'order.placed', correlation_id: 'corr-1' }],
      reservation: { status: 'HELD' },
      inventory_events: [{ event_type: 'inventory.reservation-created' }],
    });
  });

  it('reports stock, events by correlation id and stuck work', async () => {
    expect((await call('stock_status', { store_id: 's1', product_id: 'p1' })).body).toMatchObject({
      found: true,
      stock: { available: 4, reserved: 1 },
    });
    const traced = (await call('events_by_correlation', { correlation_id: 'corr-1' })).body as {
      events: unknown[];
    };
    expect(traced.events).toHaveLength(2);
    const stuck = (await call('stuck_work', { older_than_seconds: 60 })).body as {
      unpaid_orders: { id: string }[];
      holds_about_to_lapse: unknown[];
    };
    expect(stuck.unpaid_orders.map((o) => o.id)).toEqual([orderId]);
    expect(stuck.holds_about_to_lapse).toHaveLength(1);
  });

  it('suggests restocking only what will run out within the cover', async () => {
    await admin.query(
      `INSERT INTO inventory.stock_items (store_id, product_id, available, unit_price_minor, updated_at)
       VALUES ('s2', 'hot', 3, 100, now()), ('s2', 'slow', 100, 100, now())`,
    );
    await admin.query(
      `INSERT INTO inventory.reservations (id, store_id, product_id, user_id, quantity, status, order_id, expires_at)
       SELECT gen_random_uuid(), 's2', product, 'u1', units, 'CONFIRMED', gen_random_uuid(), now()
       FROM (VALUES ('hot', 4), ('hot', 4), ('hot', 4), ('slow', 2)) AS sold(product, units)`,
    );

    const { body } = await call('restock_suggestions', { store_id: 's2' });

    // 12 sold in 24 h is 0.5 an hour: 3 left lasts 6 h, and 24 h of cover needs 9 more.
    expect(body).toMatchObject({
      suggestions: [
        { product_id: 'hot', sold: 12, sold_per_hour: 0.5, hours_left: 6, suggested_quantity: 9 },
      ],
    });
    expect((body as { suggestions: unknown[] }).suggestions).toHaveLength(1);
  });

  it('cannot write, whatever it is asked', async () => {
    await expect(readOnly.query('DELETE FROM checkout.orders')).rejects.toThrow(/read-only/);
  });

  it('runs a PromQL query', async () => {
    const { isError, body } = await call('promql_query', { query: 'up' });
    expect(isError).toBe(false);
    expect(body).toEqual([]);
  });
});
