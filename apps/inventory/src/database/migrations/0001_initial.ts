import { sql, type Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`CREATE SCHEMA IF NOT EXISTS inventory`.execute(db);

  await sql`
    CREATE TABLE inventory.stock_items (
      store_id         text        NOT NULL,
      product_id       text        NOT NULL,
      available        integer     NOT NULL CHECK (available >= 0),
      reserved         integer     NOT NULL DEFAULT 0 CHECK (reserved >= 0),
      unit_price_minor integer     NOT NULL CHECK (unit_price_minor > 0),
      version          integer     NOT NULL DEFAULT 0 CHECK (version >= 0),
      updated_at       timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (store_id, product_id)
    )
  `.execute(db);

  await sql`
    CREATE TABLE inventory.reservations (
      id             uuid        PRIMARY KEY,
      store_id       text        NOT NULL,
      product_id     text        NOT NULL,
      user_id        text        NOT NULL,
      quantity       integer     NOT NULL CHECK (quantity > 0),
      status         text        NOT NULL CHECK (status IN ('ACTIVE', 'HELD', 'CONFIRMED', 'RELEASED')),
      order_id       uuid,
      release_reason text        CHECK (release_reason IN ('EXPIRED', 'PAYMENT_FAILED', 'PAYMENT_TIMEOUT', 'CANCELLED')),
      expires_at     timestamptz NOT NULL,
      created_at     timestamptz NOT NULL DEFAULT now(),
      updated_at     timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (store_id, product_id) REFERENCES inventory.stock_items (store_id, product_id),
      CHECK ((status = 'RELEASED') = (release_reason IS NOT NULL)),
      CHECK (status NOT IN ('HELD', 'CONFIRMED') OR order_id IS NOT NULL)
    )
  `.execute(db);

  await sql`
    CREATE INDEX reservations_expiry_idx ON inventory.reservations (expires_at) WHERE status = 'ACTIVE'
  `.execute(db);

  // One reservation per order: a retried or duplicated checkout cannot hold a second one.
  await sql`
    CREATE UNIQUE INDEX reservations_order_idx ON inventory.reservations (order_id) WHERE order_id IS NOT NULL
  `.execute(db);

  // Writers of one aggregate serialise on its stock_items row lock, so each later write takes
  // its identity value after the earlier one committed: per-aggregate position order is commit order.
  await sql`
    CREATE TABLE inventory.outbox (
      position          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      event_id          uuid        NOT NULL UNIQUE,
      topic             text        NOT NULL,
      message_key       text        NOT NULL,
      aggregate_version integer     NOT NULL,
      event_type        text        NOT NULL,
      envelope          jsonb       NOT NULL,
      created_at        timestamptz NOT NULL DEFAULT now(),
      published_at      timestamptz,
      UNIQUE (message_key, aggregate_version)
    )
  `.execute(db);

  await sql`
    CREATE INDEX outbox_unpublished_idx ON inventory.outbox (position) WHERE published_at IS NULL
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE inventory.outbox`.execute(db);
  await sql`DROP TABLE inventory.reservations`.execute(db);
  await sql`DROP TABLE inventory.stock_items`.execute(db);
}
