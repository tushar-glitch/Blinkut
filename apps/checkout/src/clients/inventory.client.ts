import {
  holdReservationResponseSchema,
  INTERNAL_TOKEN_HEADER,
  type HoldReservationRequest,
  type HoldReservationResponse,
} from '@blinkut/contracts';
import { CORRELATION_ID_HEADER, currentCorrelation } from '@blinkut/platform';
import { Inject, Injectable } from '@nestjs/common';
import { CHECKOUT_CONFIG, type CheckoutConfig } from '../config.js';
import { fetchJson } from './dependency.js';

@Injectable()
export class InventoryClient {
  constructor(
    @Inject(CHECKOUT_CONFIG)
    private readonly config: Pick<
      CheckoutConfig,
      'INVENTORY_URL' | 'INTERNAL_API_TOKEN' | 'DEPENDENCY_TIMEOUT_MS'
    >,
  ) {}

  // Safe to retry: holding again for the same order succeeds again.
  async hold(
    reservationId: string,
    request: HoldReservationRequest,
  ): Promise<HoldReservationResponse | 'UNAVAILABLE'> {
    const { status, body } = await fetchJson(
      'inventory',
      `${this.config.INVENTORY_URL}/internal/reservations/${reservationId}/hold`,
      {
        method: 'POST',
        headers: {
          [INTERNAL_TOKEN_HEADER]: this.config.INTERNAL_API_TOKEN,
          [CORRELATION_ID_HEADER]: currentCorrelation()?.correlationId ?? '',
        },
        body: JSON.stringify(request),
        timeoutMs: this.config.DEPENDENCY_TIMEOUT_MS,
      },
    );
    if (status === 409) return 'UNAVAILABLE';
    if (status !== 200) throw new Error(`inventory hold answered ${String(status)}`);
    return holdReservationResponseSchema.parse(body);
  }
}
