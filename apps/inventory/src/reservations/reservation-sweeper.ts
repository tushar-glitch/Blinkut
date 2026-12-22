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
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private stopped = false;

  constructor(
    private readonly reservations: ReservationService,
    @Inject(INVENTORY_CONFIG)
    private readonly config: Pick<InventoryConfig, 'RESERVATION_SWEEP_INTERVAL_MS'>,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.RESERVATION_SWEEP_INTERVAL_MS > 0) this.schedule();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }

  async sweep(): Promise<number> {
    let total = 0;
    let released: number;
    do {
      released = await this.reservations.expireDue(BATCH_SIZE);
      total += released;
    } while (released === BATCH_SIZE && !this.stopped);
    if (total > 0) this.logger.log(`released ${String(total)} expired reservations`);
    return total;
  }

  private schedule(): void {
    this.timer = setTimeout(() => {
      this.running = this.sweep()
        .then(() => undefined)
        .catch((error: unknown) => {
          this.logger.error(error);
        })
        .finally(() => {
          if (!this.stopped) this.schedule();
        });
    }, this.config.RESERVATION_SWEEP_INTERVAL_MS);
  }
}
