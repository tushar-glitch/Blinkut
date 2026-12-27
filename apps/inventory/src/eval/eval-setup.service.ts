import { randomUUIDv7 } from 'node:crypto';
import { inventoryAggregateId, type EvalSetupResponse } from '@blinkut/contracts';
import { issueAccessToken } from '@blinkut/platform';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { INVENTORY_CONFIG, type InventoryConfig } from '../config.js';
import { DATABASE, type InventoryDb } from '../database/database.js';
import { inventoryEvent } from '../events/inventory-event.js';
import { appendToOutbox } from '../events/outbox.js';
import { StockGate } from '../reservations/stock-gate.js';

const EVAL_UNIT_PRICE_MINOR = 49_900;

export interface EvalSetupCommand {
  storeId: string;
  productId: string;
  stock: number;
  users: number;
}

@Injectable()
export class EvalSetupService {
  constructor(
    @Inject(DATABASE) private readonly db: InventoryDb,
    @Inject(INVENTORY_CONFIG)
    private readonly config: Pick<InventoryConfig, 'JWT_SECRET' | 'ACCESS_TOKEN_TTL_SECONDS'>,
    private readonly gate: StockGate,
  ) {}

  async setup(command: EvalSetupCommand): Promise<EvalSetupResponse['users']> {
    await this.resetStock(command);
    this.gate.forget(inventoryAggregateId(command.storeId, command.productId));
    return Promise.all(
      Array.from({ length: command.users }, async () => {
        const id = randomUUIDv7();
        const token = await issueAccessToken(
          this.config.JWT_SECRET,
          id,
          this.config.ACCESS_TOKEN_TTL_SECONDS,
        );
        return { id, token };
      }),
    );
  }

  // The ground truth a load test checks oversell against: every unit is available, reserved
  // (active or held) or sold, and the three always add up to what was seeded.
  async snapshot(storeId: string, productId: string) {
    // One statement, so all three numbers come from the same snapshot: read separately, a
    // confirmation landing in between would count one unit twice.
    return this.db
      .selectFrom('stock_items')
      .select((eb) => [
        'available',
        'reserved',
        eb
          .selectFrom('reservations')
          .select(sql<number>`coalesce(sum(quantity), 0)::int`.as('sold'))
          .where('reservations.store_id', '=', storeId)
          .where('reservations.product_id', '=', productId)
          .where('reservations.status', '=', 'CONFIRMED')
          // Until settled, a confirmed unit is still counted in reserved.
          .where('reservations.stock_settled', '=', true)
          .$asScalar()
          .as('sold'),
      ])
      .where('store_id', '=', storeId)
      .where('product_id', '=', productId)
      .executeTakeFirst();
  }

  private resetStock({ storeId, productId, stock }: EvalSetupCommand): Promise<void> {
    return this.db.transaction().execute(async (trx) => {
      // Stock row first: reserve takes the same lock order, and holding it means no reservation
      // for this product is in flight while the old ones are cancelled.
      const level = await trx
        .insertInto('stock_items')
        .values({
          store_id: storeId,
          product_id: productId,
          available: stock,
          reserved: 0,
          version: 1,
          unit_price_minor: EVAL_UNIT_PRICE_MINOR,
          updated_at: sql<Date>`now()`,
        })
        .onConflict((oc) =>
          oc.columns(['store_id', 'product_id']).doUpdateSet((eb) => ({
            available: stock,
            reserved: 0,
            version: eb('stock_items.version', '+', 1),
            updated_at: sql<Date>`now()`,
          })),
        )
        .returning(['available', 'reserved', 'version'])
        .executeTakeFirstOrThrow();

      await trx
        .updateTable('reservations')
        .set({ status: 'RELEASED', release_reason: 'CANCELLED', updated_at: sql<Date>`now()` })
        .where('store_id', '=', storeId)
        .where('product_id', '=', productId)
        .where('status', 'in', ['ACTIVE', 'HELD'])
        .execute();
      // Their counters were just reset with the stock; settling them later would move them twice.
      await trx
        .updateTable('reservations')
        .set({ stock_settled: true })
        .where('store_id', '=', storeId)
        .where('product_id', '=', productId)
        .where('stock_settled', '=', false)
        .execute();

      await appendToOutbox(
        trx,
        inventoryEvent('inventory.stock-adjusted', level.version, {
          storeId,
          productId,
          stock: { available: level.available, reserved: level.reserved },
          reason: 'SEEDED',
        }),
      );
    });
  }
}
