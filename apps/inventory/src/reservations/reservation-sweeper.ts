import { Poller } from '@blinkut/service-kit';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { INVENTORY_CONFIG, type InventoryConfig } from '../config.js';
import { ReservationService } from './reservation.service.js';

const BATCH_SIZE = 100;

@Injectable()
export class ReservationSweeper implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(ReservationSweeper.name);
  private readonly poller: Poller;

  constructor(
    private readonly reservations: ReservationService,
    @Inject(INVENTORY_CONFIG) config: Pick<InventoryConfig, 'RESERVATION_SWEEP_INTERVAL_MS'>,
  ) {
    this.poller = new Poller(config.RESERVATION_SWEEP_INTERVAL_MS, () => this.sweep(), this.logger);
  }

  onApplicationBootstrap(): void {
    this.poller.start();
  }

  onApplicationShutdown(): Promise<void> {
    return this.poller.stop();
  }

  async sweep(): Promise<number> {
    let total = 0;
    let released: number;
    do {
      released = await this.reservations.expireDue(BATCH_SIZE);
      total += released;
    } while (released === BATCH_SIZE && !this.poller.stopping);
    if (total > 0) this.logger.log(`released ${String(total)} expired reservations`);
    const settled = await this.reservations.settleUnsettled(BATCH_SIZE);
    if (settled > 0) this.logger.warn(`settled ${String(settled)} confirmations left unsettled`);
    return total;
  }
}
