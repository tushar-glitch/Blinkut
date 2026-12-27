import { nearestStoresResponseSchema, type NearestStoresResponse } from '@blinkut/contracts';
import { ProblemException } from '@blinkut/service-kit';
import { Inject, Injectable } from '@nestjs/common';
import { INVENTORY_CONFIG, type InventoryConfig } from '../config.js';
import { ReservationService } from './reservation.service.js';

export interface NearestCommand {
  productId: string;
  userId: string;
  quantity: number;
  lat: number;
  lng: number;
}

export type NearestResult =
  | {
      outcome: 'RESERVED';
      reservationId: string;
      expiresAt: Date;
      storeId: string;
      distanceKm: number;
    }
  | { outcome: 'SOLD_OUT' };

const CANDIDATES = 5;

// Fulfils from the nearest store that has stock. The catalog knows where stores are and what
// they show in stock; inventory still decides, store by store in distance order, so a stale
// catalog only costs a try at the next store, never an oversell.
@Injectable()
export class NearestFulfilment {
  constructor(
    private readonly reservations: ReservationService,
    @Inject(INVENTORY_CONFIG) private readonly config: Pick<InventoryConfig, 'CATALOG_URL'>,
  ) {}

  async reserve(command: NearestCommand): Promise<NearestResult> {
    for (const store of await this.candidates(command)) {
      if (store.available < command.quantity) continue;
      const result = await this.reservations.reserve({
        storeId: store.store_id,
        productId: command.productId,
        userId: command.userId,
        quantity: command.quantity,
      });
      if (result.outcome === 'RESERVED') {
        return { ...result, storeId: store.store_id, distanceKm: store.distance_km };
      }
    }
    return { outcome: 'SOLD_OUT' };
  }

  private async candidates({ productId, lat, lng }: NearestCommand) {
    const params = new URLSearchParams({
      lat: String(lat),
      lng: String(lng),
      limit: String(CANDIDATES),
    });
    const url = `${this.config.CATALOG_URL}/api/products/${encodeURIComponent(productId)}/nearest-stores?${params.toString()}`;
    let body: NearestStoresResponse;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (!res.ok) throw new Error(`HTTP ${String(res.status)}`);
      body = nearestStoresResponseSchema.parse(await res.json());
    } catch {
      throw new ProblemException(
        503,
        'OVERLOADED',
        'Store lookup is unavailable, try again shortly',
        1,
      );
    }
    return body.stores;
  }
}
