import type { IncomingHttpHeaders } from 'node:http';
import { paymentWebhookEventSchema, SIGNATURE_HEADER } from '@blinkut/contracts';
import { verifyWebhookSignature } from '@blinkut/platform';
import { ProblemException } from '@blinkut/service-kit';
import { Controller, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { CHECKOUT_CONFIG, type CheckoutConfig } from '../config.js';
import { PaymentSaga } from './payment-saga.service.js';

interface RawRequest {
  headers: IncomingHttpHeaders;
  rawBody?: Buffer;
}

function parseJson(raw: Buffer): unknown {
  try {
    return JSON.parse(raw.toString());
  } catch {
    return undefined;
  }
}

@Controller('api/payments')
export class PaymentWebhookController {
  constructor(
    private readonly saga: PaymentSaga,
    @Inject(CHECKOUT_CONFIG) private readonly config: Pick<CheckoutConfig, 'WEBHOOK_SECRET'>,
  ) {}

  // The signature covers the exact bytes received, so it is checked before anything is parsed.
  // Duplicates and unknown orders are acknowledged so the provider stops retrying them.
  @Post('webhook')
  @HttpCode(200)
  async receive(@Req() req: RawRequest): Promise<{ received: true }> {
    const raw = req.rawBody ?? Buffer.alloc(0);
    const header = req.headers[SIGNATURE_HEADER];
    const verdict = verifyWebhookSignature(
      this.config.WEBHOOK_SECRET,
      typeof header === 'string' ? header : undefined,
      raw,
    );
    if (!verdict.valid) {
      throw new ProblemException(400, 'INVALID_SIGNATURE', `Signature rejected: ${verdict.reason}`);
    }

    const event = paymentWebhookEventSchema.safeParse(parseJson(raw));
    if (!event.success) {
      throw new ProblemException(400, 'VALIDATION_FAILED', 'Not a payment event this API accepts');
    }
    const { id, data } = event.data;
    await this.saga.onWebhook(id, data.order_id, { id: data.id, status: data.status });
    return { received: true };
  }
}
