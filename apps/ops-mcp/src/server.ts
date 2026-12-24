import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type pg from 'pg';
import { z } from 'zod';
import type { Prometheus } from './prometheus.js';
import {
  eventsByCorrelation,
  flashSaleHealth,
  orderTrace,
  restockSuggestions,
  stockStatus,
  stuckWork,
} from './tools.js';

function reply(result: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] };
}

async function safely(work: () => Promise<unknown>) {
  try {
    return reply(await work());
  } catch (error) {
    return { ...reply({ error: String(error) }), isError: true };
  }
}

export function createOpsServer(db: pg.Pool, prometheus: Prometheus): McpServer {
  const server = new McpServer({ name: 'blinkut-ops', version: '1.0.0' });

  server.registerTool(
    'flash_sale_health',
    {
      title: 'Flash sale health',
      description:
        'Current health of every service (up, req/s, 5xx ratio, p95), reserve outcomes, load shedding, event backlog and catalog freshness, with findings for anything abnormal. Start here.',
      inputSchema: {},
    },
    () => safely(() => flashSaleHealth(prometheus)),
  );

  server.registerTool(
    'promql_query',
    {
      title: 'Prometheus query',
      description:
        'Run an instant PromQL query. Metrics: http_server_request_duration_seconds, reservations_total, admission_*, rate_limited_total, outbox_*, events_consumed_total, catalog_projection_lag_seconds, order_events_total.',
      inputSchema: { query: z.string().min(1).describe('PromQL returning an instant vector') },
    },
    ({ query }) => safely(() => prometheus.query(query)),
  );

  server.registerTool(
    'stock_status',
    {
      title: 'Stock status',
      description:
        "Inventory's ledger for one product at one store: available and reserved units, reservations by status, and its latest events.",
      inputSchema: { store_id: z.string().min(1), product_id: z.string().min(1) },
    },
    ({ store_id, product_id }) => safely(() => stockStatus(db, store_id, product_id)),
  );

  server.registerTool(
    'order_trace',
    {
      title: 'Order trace',
      description:
        'Everything about one order: its state, payment, the reservation behind it and every event checkout and inventory wrote for it. Use it to explain why an order failed or is stuck.',
      inputSchema: { order_id: z.uuid() },
    },
    ({ order_id }) => safely(() => orderTrace(db, order_id)),
  );

  server.registerTool(
    'events_by_correlation',
    {
      title: 'Events by correlation id',
      description:
        'All events in both outboxes caused by one request, in order. Correlation ids come from x-correlation-id response headers and log lines.',
      inputSchema: { correlation_id: z.string().min(1) },
    },
    ({ correlation_id }) => safely(() => eventsByCorrelation(db, correlation_id)),
  );

  server.registerTool(
    'stuck_work',
    {
      title: 'Stuck work',
      description:
        'Orders unpaid for longer than the given age, refunds still owed, holds about to lapse and unpublished events.',
      inputSchema: {
        older_than_seconds: z
          .int()
          .positive()
          .default(120)
          .describe('Age of an unpaid order to report'),
      },
    },
    ({ older_than_seconds }) => safely(() => stuckWork(db, older_than_seconds)),
  );

  server.registerTool(
    'restock_suggestions',
    {
      title: 'Restock suggestions',
      description:
        'Store-products that will run out within cover_hours at the rate they sold over the last window_hours, with how many units to send. Most urgent first.',
      inputSchema: {
        store_id: z.string().min(1).optional().describe('Only this store'),
        window_hours: z.number().positive().max(168).default(24).describe('Sales history to use'),
        cover_hours: z
          .number()
          .positive()
          .max(168)
          .default(24)
          .describe('Stock to cover, in hours of sales'),
      },
    },
    ({ store_id, window_hours, cover_hours }) =>
      safely(() =>
        restockSuggestions(db, {
          storeId: store_id,
          windowHours: window_hours,
          coverHours: cover_hours,
        }),
      ),
  );

  return server;
}
