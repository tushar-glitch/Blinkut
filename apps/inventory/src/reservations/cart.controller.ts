import {
  reserveRequestSchema,
  type ReserveRequest,
  type ReserveResponse,
} from '@blinkut/contracts';
import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { AuthGuard, UserId } from '../http/auth.guard.js';
import { ProblemException } from '../http/problem.js';
import { ZodValidationPipe } from '../http/zod-validation.pipe.js';
import { ReservationService } from './reservation.service.js';

@Controller('api/cart')
@UseGuards(AuthGuard)
export class CartController {
  constructor(private readonly reservations: ReservationService) {}

  @Post('reserve')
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
}
