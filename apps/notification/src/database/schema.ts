import type { Generated, Selectable } from 'kysely';

export interface NotificationsTable {
  event_id: string;
  order_id: string;
  user_id: string;
  kind: string;
  message: string;
  sent_at: Generated<Date>;
}

export interface NotificationDatabase {
  notifications: NotificationsTable;
}

export type NotificationRow = Selectable<NotificationsTable>;
