import { INVENTORY_EVENTS_TOPIC } from '@blinkut/contracts';
import {
  ACCESS_TOKEN_SECRET,
  HealthController,
  OutboxRelay,
  ProblemFilter,
} from '@blinkut/service-kit';
import { Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { INVENTORY_CONFIG, type InventoryConfig } from './config.js';
import { DATABASE, INVENTORY_SCHEMA, type InventoryDb } from './database/database.js';
import { EvalSetupService } from './eval/eval-setup.service.js';
import { EvalController } from './eval/eval.controller.js';
import { CartController } from './reservations/cart.controller.js';
import { ReservationSweeper } from './reservations/reservation-sweeper.js';
import { StockGate } from './reservations/stock-gate.js';
import { ReservationService } from './reservations/reservation.service.js';

export interface AppDependencies {
  config: InventoryConfig;
  db: InventoryDb;
}

@Module({})
export class AppModule {
  static forRoot({ config, db }: AppDependencies): DynamicModule {
    return {
      module: AppModule,
      controllers: [
        HealthController,
        CartController,
        ...(config.EVAL_ENABLED ? [EvalController] : []),
      ],
      providers: [
        { provide: INVENTORY_CONFIG, useValue: config },
        { provide: ACCESS_TOKEN_SECRET, useValue: config.JWT_SECRET },
        { provide: DATABASE, useValue: db },
        { provide: APP_FILTER, useClass: ProblemFilter },
        ReservationService,
        ReservationSweeper,
        StockGate,
        {
          provide: OutboxRelay,
          useFactory: () =>
            new OutboxRelay({
              db,
              schema: INVENTORY_SCHEMA,
              topics: [INVENTORY_EVENTS_TOPIC],
              brokers: config.KAFKA_BROKERS,
              intervalMs: config.OUTBOX_RELAY_INTERVAL_MS,
            }),
        },
        ...(config.EVAL_ENABLED ? [EvalSetupService] : []),
      ],
    };
  }
}
