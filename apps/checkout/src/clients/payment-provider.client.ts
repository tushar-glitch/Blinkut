import {
  INTERNAL_TOKEN_HEADER,
  paymentSchema,
  type CreatePaymentRequest,
  type Payment,
} from '@blinkut/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { CHECKOUT_CONFIG, type CheckoutConfig } from '../config.js';
import { fetchJson } from './dependency.js';

@Injectable()
export class PaymentProviderClient {
  constructor(
    @Inject(CHECKOUT_CONFIG)
    private readonly config: Pick<
      CheckoutConfig,
      'PAYMENT_PROVIDER_URL' | 'PROVIDER_API_KEY' | 'DEPENDENCY_TIMEOUT_MS'
    >,
  ) {}

  // Idempotent per order at the provider, so a retry never charges twice.
  async create(request: CreatePaymentRequest): Promise<Payment> {
    const payment = await this.call('POST', '/v1/payments', request);
    if (!payment) throw new Error('payment provider did not create the payment');
    return payment;
  }

  get(paymentId: string): Promise<Payment | undefined> {
    return this.call('GET', `/v1/payments/${encodeURIComponent(paymentId)}`);
  }

  refund(paymentId: string): Promise<Payment | undefined> {
    return this.call('POST', `/v1/payments/${encodeURIComponent(paymentId)}/refund`);
  }

  private async call(method: string, path: string, body?: unknown): Promise<Payment | undefined> {
    const { status, body: json } = await fetchJson(
      'payment provider',
      `${this.config.PAYMENT_PROVIDER_URL}${path}`,
      {
        method,
        headers: { [INTERNAL_TOKEN_HEADER]: this.config.PROVIDER_API_KEY },
        body: body === undefined ? undefined : JSON.stringify(body),
        timeoutMs: this.config.DEPENDENCY_TIMEOUT_MS,
      },
    );
    if (status === 404) return undefined;
    if (status >= 400) throw new Error(`payment provider answered ${String(status)}`);
    return paymentSchema.parse(json);
  }
}
