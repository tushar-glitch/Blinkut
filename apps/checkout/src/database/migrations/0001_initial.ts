import { createOutboxTable } from '@blinkut/service-kit';
import { sql, type Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`CREATE SCHEMA IF NOT EXISTS checkout`.execute(db);

  await sql`
    CREATE TABLE checkout.orders (
      id              uuid        PRIMARY KEY,
      user_id         text        NOT NULL,
      idempotency_key text        NOT NULL,
      reservation_id  uuid        NOT NULL UNIQUE,
      store_id        text        NOT NULL,
      product_id      text        NOT NULL,
      quantity        integer     NOT NULL CHECK (quantity > 0),
      amount_minor    integer     NOT NULL CHECK (amount_minor > 0),
      currency        text        NOT NULL CHECK (currency = 'INR'),
      status          text        NOT NULL CHECK (status IN ('PENDING_PAYMENT', 'CONFIRMED', 'FAILED')),
      failure_reason  text        CHECK (failure_reason IN ('PAYMENT_FAILED', 'PAYMENT_TIMEOUT')),
      payment_id      text,
      -- Last status the provider reported; drives refunds of payments that land on failed orders.
      payment_status  text        CHECK (payment_status IN ('PENDING', 'SUCCEEDED', 'FAILED', 'REFUNDED')),
      version         integer     NOT NULL DEFAULT 1 CHECK (version > 0),
      created_at      timestamptz NOT NULL DEFAULT now(),
      updated_at      timestamptz NOT NULL DEFAULT now(),
      UNIQUE (user_id, idempotency_key),
      CHECK ((status = 'FAILED') = (failure_reason IS NOT NULL)),
      CHECK (status <> 'CONFIRMED' OR payment_id IS NOT NULL)
    )
  `.execute(db);

  // The payment sweeper's two queues: unpaid orders, and failed orders whose payment may need a refund.
  await sql`
    CREATE INDEX orders_pending_idx ON checkout.orders (created_at) WHERE status = 'PENDING_PAYMENT'
  `.execute(db);
  await sql`
    CREATE INDEX orders_refund_idx ON checkout.orders (updated_at)
    WHERE status = 'FAILED' AND payment_id IS NOT NULL
      AND (payment_status IS NULL OR payment_status IN ('PENDING', 'SUCCEEDED'))
  `.execute(db);

  // Webhook event ids already acted on: providers redeliver, and some deliver twice on purpose.
  await sql`
    CREATE TABLE checkout.processed_webhooks (
      event_id    text        PRIMARY KEY,
      received_at timestamptz NOT NULL DEFAULT now()
    )
  `.execute(db);

  await createOutboxTable(db, 'checkout');
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE checkout.outbox`.execute(db);
  await sql`DROP TABLE checkout.processed_webhooks`.execute(db);
  await sql`DROP TABLE checkout.orders`.execute(db);
}
