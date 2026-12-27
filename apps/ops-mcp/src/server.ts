import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type pg from 'pg';
import { z } from 'zod';
import type { Loki } from './loki.js';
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

const instant = z.iso
  .datetime({ offset: true })
  .describe('ISO-8601 time with offset, e.g. 2026-12-25T20:03:00+05:30');

// A window ending at `end` (default now), `minutes` long.
function window(end: string | undefined, minutes: number) {
  const to = end ? new Date(end) : new Date();
  return { start: new Date(to.getTime() - minutes * 60_000), end: to };
}

const windowInput = {
  end: instant.optional().describe('End of the window (default now)'),
  minutes: z.number().positive().max(1440).default(15).describe('Window length'),
};

export function createOpsServer(db: pg.Pool, prometheus: Prometheus, loki: Loki): McpServer {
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
        'Run an instant PromQL query, now or at a past time. Metrics: http_server_request_duration_seconds (labels job, route, status_code), reservations_total, admission_*, rate_limited_total, outbox_*, events_consumed_total, catalog_projection_lag_seconds, order_events_total.',
      inputSchema: {
        query: z.string().min(1).describe('PromQL returning an instant vector'),
        time: instant.optional().describe('Evaluate at this time (default now)'),
      },
    },
    ({ query, time }) => safely(() => prometheus.query(query, time ? new Date(time) : undefined)),
  );

  server.registerTool(
    'promql_range',
    {
      title: 'Prometheus range query',
      description:
        'Run a PromQL query over a time window and get a point per step: how a metric moved before, during and after an incident.',
      inputSchema: {
        query: z.string().min(1).describe('PromQL'),
        ...windowInput,
        step_seconds: z.number().int().min(5).max(3600).default(30),
      },
    },
    ({ query, end, minutes, step_seconds }) => {
      const w = window(end, minutes);
      return safely(() => prometheus.range(query, w.start, w.end, step_seconds));
    },
  );

  server.registerTool(
    'search_logs',
    {
      title: 'Search logs',
      description:
        'Structured JSON log lines from every service, newest first. Filter by service (inventory, checkout, catalog, notification, payment-mock, caddy, postgres, redpanda), level (error, warn, info) and text; pass a correlation id as text to follow one request across services. Requests that failed (5xx) are logged at error, shed ones (429) at warn.',
      inputSchema: {
        service: z.string().min(1).optional(),
        level: z.enum(['fatal', 'error', 'warn', 'info', 'debug']).optional(),
        text: z.string().min(1).optional().describe('Substring to match, e.g. a correlation id'),
        ...windowInput,
        limit: z.number().int().positive().max(500).default(100),
      },
    },
    ({ service, level, text, end, minutes, limit }) =>
      safely(() => loki.search({ service, level, contains: text, ...window(end, minutes), limit })),
  );

  server.registerTool(
    'log_counts',
    {
      title: 'Log volume',
      description:
        'Log lines per service and level in each step over a window: when an error spike started and which service it came from. Then use search_logs on that minute.',
      inputSchema: {
        service: z.string().min(1).optional(),
        level: z.enum(['fatal', 'error', 'warn', 'info', 'debug']).optional(),
        text: z.string().min(1).optional(),
        ...windowInput,
        step_seconds: z.number().int().min(10).max(3600).default(60),
      },
    },
    ({ service, level, text, end, minutes, step_seconds }) =>
      safely(() =>
        loki.counts({ service, level, contains: text, ...window(end, minutes) }, step_seconds),
      ),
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
