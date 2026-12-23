import type { Currency, OrderFailureReason, OrderStatus, PaymentStatus } from '@blinkut/contracts';
import type { OutboxTable } from '@blinkut/service-kit';
import type { ColumnType, Generated, Selectable } from 'kysely';

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;

export interface OrdersTable {
  id: string;
  user_id: string;
  idempotency_key: string;
  reservation_id: string;
  store_id: string;
  product_id: string;
  quantity: number;
  amount_minor: number;
  currency: Currency;
  status: OrderStatus;
  failure_reason: OrderFailureReason | null;
  payment_id: string | null;
  payment_status: PaymentStatus | null;
  version: Generated<number>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface ProcessedWebhooksTable {
  event_id: string;
  received_at: ColumnType<Date, never, never>;
}

export interface CheckoutDatabase {
  orders: OrdersTable;
  outbox: OutboxTable;
  processed_webhooks: ProcessedWebhooksTable;
}

export type OrderRow = Selectable<OrdersTable>;
