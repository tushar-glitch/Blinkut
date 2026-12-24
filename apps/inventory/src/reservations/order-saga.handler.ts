import { orderEventSchema, type OrderEvent } from '@blinkut/contracts';
import { runWithCorrelation } from '@blinkut/platform';
import { PoisonMessageError } from '@blinkut/service-kit';
import { Injectable, Logger } from '@nestjs/common';
import { ReservationService } from './reservation.service.js';

export const ORDER_SAGA_GROUP_ID = 'inventory-order-saga';

function parseEvent(value: Buffer | null): OrderEvent | null {
  try {
    const parsed = orderEventSchema.safeParse(JSON.parse(value?.toString() ?? ''));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

// Inventory's side of the checkout saga: a confirmed order consumes its held units, a failed one
// returns them. Both transitions are compare-and-set, so redelivered events change nothing.
@Injectable()
export class OrderSagaHandler {
  private readonly logger = new Logger(OrderSagaHandler.name);

  constructor(private readonly reservations: ReservationService) {}

  async handle(value: Buffer | null): Promise<void> {
    const event = parseEvent(value);
    if (!event) throw new PoisonMessageError('not a valid order event');
    await runWithCorrelation(
      { correlationId: event.correlationId, causationId: event.eventId },
      () => this.apply(event),
    );
  }

  private async apply(event: OrderEvent): Promise<void> {
    const { reservationId, orderId } = event.payload;
    switch (event.eventType) {
      case 'order.confirmed': {
        const result = await this.reservations.confirm(reservationId, orderId);
        if (
          result === 'SKIPPED' &&
          (await this.reservations.statusOf(reservationId)) !== 'CONFIRMED'
        ) {
          // Checkout confirmed an order whose hold had already lapsed: needs a refund, by hand for now.
          this.logger.error(`order ${orderId} confirmed after its reservation was released`);
        }
        return;
      }
      case 'order.failed':
        await this.reservations.release(reservationId, orderId, event.payload.reason);
        return;
      case 'order.placed':
      case 'order.payment-refunded':
        return;
    }
  }
}
