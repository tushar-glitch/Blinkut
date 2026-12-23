import {
  checkoutRequestSchema,
  IDEMPOTENCY_KEY_HEADER,
  idempotencyKeySchema,
  type CheckoutRequest,
  type OrderResponse,
} from '@blinkut/contracts';
import { AuthGuard, ProblemException, UserId, ZodValidationPipe } from '@blinkut/service-kit';
import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CheckoutService } from './checkout.service.js';
import { toOrderResponse } from './order-response.js';

@Controller('api')
@UseGuards(AuthGuard)
export class OrdersController {
  constructor(private readonly checkoutService: CheckoutService) {}

  @Post('checkout')
  async checkout(
    @UserId() userId: string,
    @Headers(IDEMPOTENCY_KEY_HEADER) idempotencyKey: string | undefined,
    @Body(new ZodValidationPipe(checkoutRequestSchema)) body: CheckoutRequest,
  ): Promise<OrderResponse> {
    const key = idempotencyKeySchema.safeParse(idempotencyKey);
    if (!key.success) {
      throw new ProblemException(
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Send an Idempotency-Key header (1-255 characters) so retries are safe',
      );
    }
    const order = await this.checkoutService.checkout({
      userId,
      idempotencyKey: key.data,
      reservationId: body.reservation_id,
    });
    return toOrderResponse(order);
  }

  @Get('orders/:id')
  async order(
    @UserId() userId: string,
    @Param('id', new ParseUUIDPipe()) orderId: string,
  ): Promise<OrderResponse> {
    const order = await this.checkoutService.findForUser(orderId, userId);
    if (!order) throw new ProblemException(404, 'NOT_FOUND', 'No such order');
    return toOrderResponse(order);
  }
}
