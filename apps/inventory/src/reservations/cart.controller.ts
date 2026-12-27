import {
  reserveNearestRequestSchema,
  reserveRequestSchema,
  type ReserveNearestRequest,
  type ReserveNearestResponse,
  type ReserveRequest,
  type ReserveResponse,
} from '@blinkut/contracts';
import {
  AdmissionInterceptor,
  AuthGuard,
  ProblemException,
  RateLimitGuard,
  UserId,
  ZodValidationPipe,
} from '@blinkut/service-kit';
import { Body, Controller, Post, UseGuards, UseInterceptors } from '@nestjs/common';
import { NearestFulfilment } from './nearest-fulfilment.js';
import { ReservationService } from './reservation.service.js';

@Controller('api/cart')
export class CartController {
  constructor(
    private readonly reservations: ReservationService,
    private readonly nearest: NearestFulfilment,
  ) {}

  // Cheapest check first: who you are, then how often you ask, then a place in the waiting room.
  @Post('reserve')
  @UseGuards(AuthGuard, RateLimitGuard)
  @UseInterceptors(AdmissionInterceptor)
  async reserve(
    @UserId() userId: string,
    @Body(new ZodValidationPipe(reserveRequestSchema)) body: ReserveRequest,
  ): Promise<ReserveResponse> {
    const result = await this.reservations.reserve({
      storeId: body.store_id,
      productId: body.product_id,
      userId,
      quantity: body.qty,
    });

    switch (result.outcome) {
      case 'RESERVED':
        return { reservation_id: result.reservationId, expires_at: result.expiresAt.toISOString() };
      case 'SOLD_OUT':
        throw new ProblemException(409, 'SOLD_OUT', 'Not enough stock left for this product');
      case 'NOT_FOUND':
        throw new ProblemException(404, 'NOT_FOUND', 'This store does not sell this product');
    }
  }

  // The same protections as reserve; the buyer gives a location and gets the nearest store that
  // still has the product.
  @Post('reserve-nearest')
  @UseGuards(AuthGuard, RateLimitGuard)
  @UseInterceptors(AdmissionInterceptor)
  async reserveNearest(
    @UserId() userId: string,
    @Body(new ZodValidationPipe(reserveNearestRequestSchema)) body: ReserveNearestRequest,
  ): Promise<ReserveNearestResponse> {
    const result = await this.nearest.reserve({
      productId: body.product_id,
      userId,
      quantity: body.qty,
      lat: body.lat,
      lng: body.lng,
    });
    if (result.outcome === 'SOLD_OUT') {
      throw new ProblemException(
        409,
        'SOLD_OUT',
        'No store near you has enough of this product left',
      );
    }
    return {
      reservation_id: result.reservationId,
      expires_at: result.expiresAt.toISOString(),
      store_id: result.storeId,
      distance_km: result.distanceKm,
    };
  }
}
