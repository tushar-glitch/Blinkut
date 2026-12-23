import { SIGNATURE_HEADER, type PaymentWebhookEvent } from '@blinkut/contracts';
import { signWebhook } from '@blinkut/platform';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { PROVIDER_CONFIG, type ProviderConfig } from './config.js';

const ATTEMPTS = 5;
const TIMEOUT_MS = 5000;

// Delivers like a real provider: signed, retried with backoff on any non-2xx or network error.
@Injectable()
export class WebhookSender {
  private readonly logger = new Logger(WebhookSender.name);

  constructor(
    @Inject(PROVIDER_CONFIG)
    private readonly config: Pick<ProviderConfig, 'WEBHOOK_URL' | 'WEBHOOK_SECRET'>,
  ) {}

  async deliver(event: PaymentWebhookEvent): Promise<boolean> {
    const body = JSON.stringify(event);
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      try {
        const res = await fetch(this.config.WEBHOOK_URL, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            [SIGNATURE_HEADER]: signWebhook(
              this.config.WEBHOOK_SECRET,
              body,
              Math.floor(Date.now() / 1000),
            ),
          },
          body,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (res.ok) return true;
        this.logger.warn(
          `webhook ${event.id} got ${String(res.status)} (attempt ${String(attempt)})`,
        );
      } catch (error) {
        this.logger.warn(
          `webhook ${event.id} failed (attempt ${String(attempt)}): ${String(error)}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt));
    }
    this.logger.error(`webhook ${event.id} abandoned after ${String(ATTEMPTS)} attempts`);
    return false;
  }
}
