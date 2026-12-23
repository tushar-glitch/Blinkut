import { Poller } from '@blinkut/service-kit';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { CHECKOUT_CONFIG, type CheckoutConfig } from '../config.js';
import { PaymentSaga } from './payment-saga.service.js';

const BATCH_SIZE = 100;

// The saga's clock: fails orders whose payment never arrived and settles refunds that are owed,
// covering lost webhooks and a provider that was briefly unreachable.
@Injectable()
export class PaymentSweeper implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly poller: Poller;

  constructor(
    private readonly saga: PaymentSaga,
    @Inject(CHECKOUT_CONFIG) config: Pick<CheckoutConfig, 'PAYMENT_SWEEP_INTERVAL_MS'>,
  ) {
    this.poller = new Poller(
      config.PAYMENT_SWEEP_INTERVAL_MS,
      () => this.sweep(),
      new Logger(PaymentSweeper.name),
    );
  }

  onApplicationBootstrap(): void {
    this.poller.start();
  }

  onApplicationShutdown(): Promise<void> {
    return this.poller.stop();
  }

  async sweep(): Promise<void> {
    await this.saga.resolveOverdue(BATCH_SIZE);
    await this.saga.settleRefunds(BATCH_SIZE);
  }
}
