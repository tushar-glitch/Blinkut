import { INVENTORY_EVENTS_TOPIC, ORDER_EVENTS_TOPIC } from '@blinkut/contracts';
import {
  ACCESS_TOKEN_SECRET,
  ADMISSION_QUEUE,
  AdmissionQueue,
  EventConsumer,
  HealthController,
  INTERNAL_API_TOKEN,
  OutboxRelay,
  ProblemFilter,
  RATE_LIMITER,
  RateLimiter,
  type Redis,
} from '@blinkut/service-kit';
import { Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { INVENTORY_CONFIG, type InventoryConfig } from './config.js';
import { DATABASE, INVENTORY_SCHEMA, type InventoryDb } from './database/database.js';
import { EvalSetupService } from './eval/eval-setup.service.js';
import { EvalController } from './eval/eval.controller.js';
import { CartController } from './reservations/cart.controller.js';
import { NearestFulfilment } from './reservations/nearest-fulfilment.js';
import { ReservationSweeper } from './reservations/reservation-sweeper.js';
import { StockGate } from './reservations/stock-gate.js';
import { InternalReservationsController } from './reservations/internal-reservations.controller.js';
import { ORDER_SAGA_GROUP_ID, OrderSagaHandler } from './reservations/order-saga.handler.js';
import { ReservationService } from './reservations/reservation.service.js';

export interface AppDependencies {
  config: InventoryConfig;
  db: InventoryDb;
  redis: Redis;
}

@Module({})
export class AppModule {
  static forRoot({ config, db, redis }: AppDependencies): DynamicModule {
    return {
      module: AppModule,
      controllers: [
        HealthController,
        CartController,
        InternalReservationsController,
        ...(config.EVAL_ENABLED ? [EvalController] : []),
      ],
      providers: [
        { provide: INVENTORY_CONFIG, useValue: config },
        { provide: ACCESS_TOKEN_SECRET, useValue: config.JWT_SECRET },
        { provide: INTERNAL_API_TOKEN, useValue: config.INTERNAL_API_TOKEN },
        {
          provide: ADMISSION_QUEUE,
          useValue: new AdmissionQueue({
            name: 'reserve',
            maxActive: config.RESERVE_MAX_ACTIVE,
            maxWaiting: config.RESERVE_MAX_WAITING,
            maxWaitMs: config.RESERVE_MAX_WAIT_MS,
          }),
        },
        {
          provide: RATE_LIMITER,
          useValue: new RateLimiter({
            redis,
            name: 'reserve',
            limit: config.RESERVE_RATE_LIMIT_PER_SECOND,
            windowMs: 1000,
          }),
        },
        { provide: DATABASE, useValue: db },
        { provide: APP_FILTER, useClass: ProblemFilter },
        ReservationService,
        NearestFulfilment,
        ReservationSweeper,
        StockGate,
        OrderSagaHandler,
        {
          provide: EventConsumer,
          inject: [OrderSagaHandler],
          useFactory: (saga: OrderSagaHandler) =>
            new EventConsumer({
              brokers: config.KAFKA_BROKERS,
              groupId: ORDER_SAGA_GROUP_ID,
              topic: ORDER_EVENTS_TOPIC,
              enabled: config.ORDER_CONSUMER_ENABLED,
              handle: (value) => saga.handle(value),
            }),
        },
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
