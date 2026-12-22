import {
  evalSetupRequestSchema,
  type EvalSetupRequest,
  type EvalSetupResponse,
} from '@blinkut/contracts';
import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ZodValidationPipe } from '../http/zod-validation.pipe.js';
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
}
