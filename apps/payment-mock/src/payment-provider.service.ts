import { randomUUID } from 'node:crypto';
import type { CreatePaymentRequest, Payment, PaymentWebhookEvent } from '@blinkut/contracts';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { PROVIDER_CONFIG, type ProviderConfig } from './config.js';
import { WebhookSender } from './webhook-sender.js';

export const RANDOM = Symbol('RANDOM');

// ponytail: payments live in memory; a restart loses pending ones, which the merchant's payment
// timeout already has to survive.
@Injectable()
export class PaymentProviderService implements OnApplicationShutdown {
  private readonly logger = new Logger(PaymentProviderService.name);
  private readonly payments = new Map<string, Payment>();
  private readonly byOrder = new Map<string, string>();
  private readonly timers = new Set<NodeJS.Timeout>();

  constructor(
    @Inject(PROVIDER_CONFIG) private readonly config: ProviderConfig,
    private readonly webhooks: WebhookSender,
    @Inject(RANDOM) private readonly random: () => number,
  ) {}

  onApplicationShutdown(): void {
    for (const timer of this.timers) clearTimeout(timer);
  }

  // Idempotent per order: asking twice for the same order returns the same payment.
  create(request: CreatePaymentRequest): Payment {
    const existing = this.byOrder.get(request.order_id);
    if (existing) return this.get(existing) as Payment;

    const payment: Payment = {
      id: `pay_${randomUUID()}`,
      order_id: request.order_id,
      amount_minor: request.amount_minor,
      currency: request.currency,
      status: 'PENDING',
      failure_reason: null,
    };
    this.payments.set(payment.id, payment);
    this.byOrder.set(payment.order_id, payment.id);

    const { SETTLE_DELAY_MIN_MS: min, SETTLE_DELAY_MAX_MS: max } = this.config;
    this.later(min + this.random() * (max - min), () => {
      this.settle(payment.id);
    });
    return { ...payment };
  }

  get(paymentId: string): Payment | undefined {
    const payment = this.payments.get(paymentId);
    return payment && { ...payment };
  }

  refund(paymentId: string): Payment | undefined {
    const payment = this.payments.get(paymentId);
    if (payment?.status !== 'SUCCEEDED') return payment && { ...payment };
    payment.status = 'REFUNDED';
    this.notify({ type: 'payment.refunded', data: { ...payment, status: 'REFUNDED' } });
    return { ...payment };
  }

  private settle(paymentId: string): void {
    const payment = this.payments.get(paymentId);
    if (payment?.status !== 'PENDING') return;
    if (this.random() < this.config.PAYMENT_FAILURE_RATE) {
      payment.status = 'FAILED';
      payment.failure_reason = 'card_declined';
      this.notify({ type: 'payment.failed', data: { ...payment, status: 'FAILED' } });
    } else {
      payment.status = 'SUCCEEDED';
      this.notify({ type: 'payment.succeeded', data: { ...payment, status: 'SUCCEEDED' } });
    }
  }

  private notify(event: Omit<PaymentWebhookEvent, 'id' | 'created'>): void {
    const full = {
      ...event,
      id: `evt_${randomUUID()}`,
      created: Math.floor(Date.now() / 1000),
    } as PaymentWebhookEvent;
    if (this.random() < this.config.WEBHOOK_DROP_RATE) {
      this.logger.warn(`dropping webhook ${full.id} for ${full.data.id}`);
      return;
    }
    const copies = this.random() < this.config.WEBHOOK_DUPLICATE_RATE ? 2 : 1;
    for (let i = 0; i < copies; i++) {
      this.later(i * 100, () => void this.webhooks.deliver(full));
    }
  }

  private later(delayMs: number, fn: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      fn();
    }, delayMs);
    this.timers.add(timer);
  }
}
