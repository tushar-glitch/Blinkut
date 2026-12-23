import {
  evalSetupRequestSchema,
  type EvalSetupRequest,
  type EvalSetupResponse,
} from '@blinkut/contracts';
import { ProblemException, ZodValidationPipe } from '@blinkut/service-kit';
import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { EvalSetupService } from './eval-setup.service.js';

@Controller('api/eval')
export class EvalController {
  constructor(private readonly evalSetup: EvalSetupService) {}

  @Post('setup')
  @HttpCode(200)
  async setup(
    @Body(new ZodValidationPipe(evalSetupRequestSchema)) body: EvalSetupRequest,
  ): Promise<EvalSetupResponse> {
    const users = await this.evalSetup.setup({
      storeId: body.store_id,
      productId: body.product_id,
      stock: body.stock,
      users: body.users,
    });
    return { users };
  }

  @Get('inventory/:storeId/:productId')
  async inventory(
    @Param('storeId') storeId: string,
    @Param('productId') productId: string,
  ): Promise<{ available: number; reserved: number; sold: number }> {
    const snapshot = await this.evalSetup.snapshot(storeId, productId);
    if (!snapshot) throw new ProblemException(404, 'NOT_FOUND', 'No such store product');
    return snapshot;
  }
}
