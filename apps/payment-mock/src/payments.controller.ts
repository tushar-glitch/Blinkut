import {
  createPaymentRequestSchema,
  type CreatePaymentRequest,
  type Payment,
} from '@blinkut/contracts';
import { InternalTokenGuard, ProblemException, ZodValidationPipe } from '@blinkut/service-kit';
import { Body, Controller, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { PaymentProviderService } from './payment-provider.service.js';

@Controller('v1/payments')
@UseGuards(InternalTokenGuard)
export class PaymentsController {
  constructor(private readonly provider: PaymentProviderService) {}

  @Post()
  create(
    @Body(new ZodValidationPipe(createPaymentRequestSchema)) body: CreatePaymentRequest,
  ): Payment {
    return this.provider.create(body);
  }

  @Get(':id')
  get(@Param('id') id: string): Payment {
    return this.found(this.provider.get(id));
  }

  @Post(':id/refund')
  @HttpCode(200)
  refund(@Param('id') id: string): Payment {
    return this.found(this.provider.refund(id));
  }

  private found(payment: Payment | undefined): Payment {
    if (!payment) throw new ProblemException(404, 'NOT_FOUND', 'No such payment');
    return payment;
  }
}
