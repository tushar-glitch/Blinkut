import { ORDER_EVENTS_TOPIC } from '@blinkut/contracts';
import {
  ACCESS_TOKEN_SECRET,
  HealthController,
  OutboxRelay,
  ProblemFilter,
} from '@blinkut/service-kit';
import { Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { InventoryClient } from './clients/inventory.client.js';
import { PaymentProviderClient } from './clients/payment-provider.client.js';
import { CHECKOUT_CONFIG, type CheckoutConfig } from './config.js';
import { CHECKOUT_SCHEMA, DATABASE, type CheckoutDb } from './database/database.js';
import { CheckoutService } from './orders/checkout.service.js';
import { OrdersController } from './orders/orders.controller.js';
import { PaymentSaga } from './payments/payment-saga.service.js';
import { PaymentSweeper } from './payments/payment-sweeper.js';
import { PaymentWebhookController } from './payments/payment-webhook.controller.js';

export interface AppDependencies {
  config: CheckoutConfig;
  db: CheckoutDb;
}

@Module({})
export class AppModule {
  static forRoot({ config, db }: AppDependencies): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController, OrdersController, PaymentWebhookController],
      providers: [
        { provide: CHECKOUT_CONFIG, useValue: config },
        { provide: DATABASE, useValue: db },
        { provide: ACCESS_TOKEN_SECRET, useValue: config.JWT_SECRET },
        { provide: APP_FILTER, useClass: ProblemFilter },
        InventoryClient,
        PaymentProviderClient,
        CheckoutService,
        PaymentSaga,
        PaymentSweeper,
        {
          provide: OutboxRelay,
          useFactory: () =>
            new OutboxRelay({
              db,
              schema: CHECKOUT_SCHEMA,
              topics: [ORDER_EVENTS_TOPIC],
              brokers: config.KAFKA_BROKERS,
              intervalMs: config.OUTBOX_RELAY_INTERVAL_MS,
            }),
        },
      ],
    };
  }
}
