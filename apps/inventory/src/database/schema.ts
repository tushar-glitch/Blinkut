import type { ColumnType, Generated, Insertable, Selectable, Updateable } from 'kysely';

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;

export type ReservationStatus = 'ACTIVE' | 'HELD' | 'CONFIRMED' | 'RELEASED';
export type ReleaseReason = 'EXPIRED' | 'PAYMENT_FAILED' | 'PAYMENT_TIMEOUT' | 'CANCELLED';

export interface StockItemsTable {
  store_id: string;
  product_id: string;
  available: number;
  reserved: Generated<number>;
  unit_price_minor: number;
  version: Generated<number>;
  updated_at: Timestamp;
}

export interface ReservationsTable {
  id: string;
  store_id: string;
  product_id: string;
  user_id: string;
  quantity: number;
  status: ReservationStatus;
  order_id: string | null;
  release_reason: ReleaseReason | null;
  expires_at: Timestamp;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface OutboxTable {
  position: ColumnType<string, never, never>;
  event_id: string;
  topic: string;
  message_key: string;
  aggregate_version: number;
  event_type: string;
  envelope: ColumnType<unknown, string, never>;
  created_at: Timestamp;
  published_at: ColumnType<Date | null, null | undefined, Date | null>;
}

export interface InventoryDatabase {
  stock_items: StockItemsTable;
  reservations: ReservationsTable;
  outbox: OutboxTable;
}

export type StockItem = Selectable<StockItemsTable>;
export type Reservation = Selectable<ReservationsTable>;
export type NewReservation = Insertable<ReservationsTable>;
export type ReservationUpdate = Updateable<ReservationsTable>;
export type OutboxRow = Selectable<OutboxTable>;
