import type pg from 'pg';
import type { Prometheus, Sample } from './prometheus.js';

const H = 'http_server_request_duration_seconds';

function byLabel(samples: Sample[], label: string): Record<string, number> {
  return Object.fromEntries(samples.map((s) => [s.labels[label] ?? 'all', round(s.value)]));
}

function round(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 1000) / 1000 : 0;
}

// A one-call answer to "is the sale healthy?": RED per service, the flash-sale signals, and
// plain-language findings for anything outside its normal range.
export async function flashSaleHealth(prometheus: Prometheus) {
  const q = (promql: string) => prometheus.query(promql);
  const [up, rps, errors, p95, outcomes, shed, backlog, lag, consumerErrors] = await Promise.all([
    q('min by (job) (up)'),
    q(`sum by (job) (rate(${H}_count[1m]))`),
    q(
      `sum by (job) (rate(${H}_count{status_code=~"5.."}[5m])) / sum by (job) (rate(${H}_count[5m]))`,
    ),
    q(`histogram_quantile(0.95, sum by (le, job) (rate(${H}_bucket[5m])))`),
    q('sum by (outcome) (increase(reservations_total[5m]))'),
    q('sum(rate(admission_shed_total[1m])) + sum(rate(rate_limited_total[1m]))'),
    q('max by (schema) (outbox_oldest_unpublished_seconds)'),
    q('histogram_quantile(0.95, sum by (le) (rate(catalog_projection_lag_seconds_bucket[5m])))'),
    q('sum by (group) (rate(events_consumed_total{outcome="error"}[5m]))'),
  ]);

  const findings: string[] = [];
  for (const s of up) if (s.value < 1) findings.push(`${s.labels.job ?? '?'}: an instance is down`);
  for (const s of errors) {
    if (s.value > 0.01) {
      findings.push(`${s.labels.job ?? '?'}: ${(s.value * 100).toFixed(1)}% of requests are 5xx`);
    }
  }
  for (const s of p95) {
    if (s.value > 0.5) findings.push(`${s.labels.job ?? '?'}: p95 latency ${s.value.toFixed(2)} s`);
  }
  for (const s of backlog) {
    if (s.value > 5) {
      findings.push(
        `${s.labels.schema ?? '?'} outbox: oldest unpublished event is ${s.value.toFixed(0)} s old (relay or Redpanda)`,
      );
    }
  }
  const lagP95 = lag[0]?.value ?? 0;
  if (lagP95 > 5) findings.push(`catalog is ${lagP95.toFixed(1)} s behind inventory (p95)`);
  for (const s of consumerErrors) {
    if (s.value > 0) findings.push(`consumer ${s.labels.group ?? '?'} is failing events`);
  }
  const shedRate = shed[0]?.value ?? 0;
  if (shedRate > 0) {
    findings.push(
      `shedding ${shedRate.toFixed(1)} req/s with 429 (expected during a spike; persistent shedding means more capacity is needed)`,
    );
  }

  return {
    services: Object.fromEntries(
      [...new Set([...up, ...rps].map((s) => s.labels.job ?? '?'))].map((job) => [
        job,
        {
          up: up.find((s) => s.labels.job === job)?.value === 1,
          requests_per_second: byLabel(rps, 'job')[job] ?? 0,
          error_ratio_5m: byLabel(errors, 'job')[job] ?? 0,
          p95_seconds_5m: byLabel(p95, 'job')[job] ?? 0,
        },
      ]),
    ),
    reserve_outcomes_5m: byLabel(outcomes, 'outcome'),
    shed_per_second: round(shedRate),
    outbox_backlog_seconds: byLabel(backlog, 'schema'),
    catalog_lag_p95_seconds: round(lagP95),
    findings: findings.length > 0 ? findings : ['nothing unusual'],
  };
}

export async function stockStatus(db: pg.Pool, storeId: string, productId: string) {
  const [stock, reservations, events] = await Promise.all([
    db.query<Record<string, unknown>>(
      `SELECT available, reserved, version, unit_price_minor, updated_at
       FROM inventory.stock_items WHERE store_id = $1 AND product_id = $2`,
      [storeId, productId],
    ),
    db.query<Record<string, unknown>>(
      `SELECT status, release_reason, count(*)::int AS reservations, sum(quantity)::int AS units,
              min(expires_at) FILTER (WHERE status IN ('ACTIVE', 'HELD')) AS next_expiry
       FROM inventory.reservations WHERE store_id = $1 AND product_id = $2
       GROUP BY status, release_reason ORDER BY status`,
      [storeId, productId],
    ),
    db.query<Record<string, unknown>>(
      `SELECT aggregate_version, event_type, created_at, published_at
       FROM inventory.outbox WHERE message_key = $1 ORDER BY position DESC LIMIT 10`,
      [`${storeId}:${productId}`],
    ),
  ]);
  if (stock.rows.length === 0) return { found: false };
  return {
    found: true,
    stock: stock.rows[0],
    reservations: reservations.rows,
    recent_events: events.rows,
  };
}

// The whole saga for one order: checkout's view, inventory's view, and every event both wrote.
export async function orderTrace(db: pg.Pool, orderId: string) {
  const order = await db.query<Record<string, unknown>>(
    `SELECT id, user_id, status, failure_reason, payment_id, payment_status, reservation_id,
            store_id, product_id, quantity, amount_minor, version, created_at, updated_at
     FROM checkout.orders WHERE id = $1`,
    [orderId],
  );
  const row = order.rows[0] as { reservation_id: string } | undefined;
  if (!row) return { found: false };
  const [orderEvents, reservation, inventoryEvents] = await Promise.all([
    db.query<Record<string, unknown>>(
      `SELECT aggregate_version, event_type, envelope->>'correlationId' AS correlation_id,
              created_at, published_at
       FROM checkout.outbox WHERE message_key = $1 ORDER BY position`,
      [orderId],
    ),
    db.query<Record<string, unknown>>(
      `SELECT status, release_reason, quantity, expires_at, created_at, updated_at
       FROM inventory.reservations WHERE id = $1`,
      [row.reservation_id],
    ),
    // ponytail: scans the outbox; index envelope->'payload'->>'reservationId' if traces get slow.
    db.query<Record<string, unknown>>(
      `SELECT aggregate_version, event_type, created_at, published_at
       FROM inventory.outbox WHERE envelope->'payload'->>'reservationId' = $1 ORDER BY position`,
      [row.reservation_id],
    ),
  ]);
  return {
    found: true,
    order: order.rows[0],
    order_events: orderEvents.rows,
    reservation: reservation.rows[0] ?? null,
    inventory_events: inventoryEvents.rows,
  };
}

export async function eventsByCorrelation(db: pg.Pool, correlationId: string) {
  const { rows } = await db.query<Record<string, unknown>>(
    `SELECT * FROM (
       SELECT 'inventory' AS producer, message_key, aggregate_version, event_type, created_at, published_at
       FROM inventory.outbox WHERE envelope->>'correlationId' = $1
       UNION ALL
       SELECT 'checkout', message_key, aggregate_version, event_type, created_at, published_at
       FROM checkout.outbox WHERE envelope->>'correlationId' = $1
     ) events ORDER BY created_at LIMIT 200`,
    [correlationId],
  );
  return { events: rows };
}

// Things a person may need to act on: payments the saga has not settled yet, refunds still owed,
// holds about to lapse, and events not yet published.
export async function stuckWork(db: pg.Pool, olderThanSeconds: number) {
  const [pending, refunds, holds, outbox] = await Promise.all([
    db.query<Record<string, unknown>>(
      `SELECT id, created_at, payment_id, payment_status FROM checkout.orders
       WHERE status = 'PENDING_PAYMENT' AND created_at < now() - make_interval(secs => $1)
       ORDER BY created_at LIMIT 50`,
      [olderThanSeconds],
    ),
    db.query<Record<string, unknown>>(
      `SELECT id, payment_id, updated_at FROM checkout.orders
       WHERE status = 'FAILED' AND payment_status = 'SUCCEEDED' ORDER BY updated_at LIMIT 50`,
    ),
    db.query<Record<string, unknown>>(
      `SELECT id, order_id, store_id, product_id, expires_at FROM inventory.reservations
       WHERE status = 'HELD' AND expires_at < now() + interval '2 minutes'
       ORDER BY expires_at LIMIT 50`,
    ),
    db.query<Record<string, unknown>>(
      `SELECT 'inventory' AS schema, count(*)::int AS unpublished, min(created_at) AS oldest
       FROM inventory.outbox WHERE published_at IS NULL
       UNION ALL
       SELECT 'checkout', count(*)::int, min(created_at)
       FROM checkout.outbox WHERE published_at IS NULL`,
    ),
  ]);
  return {
    unpaid_orders: pending.rows,
    refunds_owed: refunds.rows,
    holds_about_to_lapse: holds.rows,
    unpublished_events: outbox.rows,
  };
}

// What to send to which store before it runs dry: confirmed sales over the window give a demand
// rate, and any store-product whose stock covers less than `coverHours` of it gets a suggested
// quantity that tops it up to `coverHours`. Most urgent (fewest hours left) first.
// ponytail: a flat average over the window; weight recent hours or forecast by time of day if
// suggestions lag a ramping sale.
export async function restockSuggestions(
  db: pg.Pool,
  {
    storeId,
    windowHours,
    coverHours,
  }: { storeId?: string; windowHours: number; coverHours: number },
) {
  const { rows } = await db.query<Record<string, unknown>>(
    `WITH sales AS (
       SELECT store_id, product_id, sum(quantity)::int AS sold
       FROM inventory.reservations
       WHERE status = 'CONFIRMED' AND updated_at > now() - make_interval(hours => $1)
       GROUP BY store_id, product_id
     )
     SELECT s.store_id, s.product_id, s.available, s.reserved, sales.sold,
            round(sales.sold::numeric / $1, 2)::float AS sold_per_hour,
            round(s.available * $1::numeric / sales.sold, 1)::float AS hours_left,
            ceil(sales.sold::numeric * $2 / $1)::int - s.available AS suggested_quantity
     FROM sales JOIN inventory.stock_items s USING (store_id, product_id)
     WHERE ($3::text IS NULL OR s.store_id = $3)
       AND s.available < sales.sold::numeric * $2 / $1
     ORDER BY hours_left, sold_per_hour DESC
     LIMIT 50`,
    [windowHours, coverHours, storeId ?? null],
  );
  return { window_hours: windowHours, cover_hours: coverHours, suggestions: rows };
}
