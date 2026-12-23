import {
  holdReservationRequestSchema,
  type HoldReservationRequest,
  type HoldReservationResponse,
} from '@blinkut/contracts';
import { InternalTokenGuard, ProblemException, ZodValidationPipe } from '@blinkut/service-kit';
import { Body, Controller, HttpCode, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ReservationService } from './reservation.service.js';

@Controller('internal/reservations')
@UseGuards(InternalTokenGuard)
export class InternalReservationsController {
  constructor(private readonly reservations: ReservationService) {}

  @Post(':id/hold')
  @HttpCode(200)
  async hold(
    @Param('id', new ParseUUIDPipe()) reservationId: string,
    @Body(new ZodValidationPipe(holdReservationRequestSchema)) body: HoldReservationRequest,
  ): Promise<HoldReservationResponse> {
    const result = await this.reservations.hold({
      reservationId,
      userId: body.user_id,
      orderId: body.order_id,
    });
    if (result.outcome === 'UNAVAILABLE') {
      throw new ProblemException(
        409,
        'RESERVATION_UNAVAILABLE',
        'The reservation is not yours, has expired or belongs to another order',
      );
    }
    return {
      reservation_id: reservationId,
      store_id: result.storeId,
      product_id: result.productId,
      qty: result.quantity,
      unit_price_minor: result.unitPriceMinor,
    };
  }
}
