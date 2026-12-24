import { ORDER_EVENTS_TOPIC } from '@blinkut/contracts';
import { EventConsumer, HealthController } from '@blinkut/service-kit';
import { Module, type DynamicModule } from '@nestjs/common';
import type { NotificationConfig } from './config.js';
import { DATABASE, type NotificationDb } from './database/database.js';
import { NOTIFIER_GROUP_ID, NotificationWorker } from './notifications/notification-worker.js';

export interface AppDependencies {
  config: NotificationConfig;
  db: NotificationDb;
}

@Module({})
export class AppModule {
  static forRoot({ config, db }: AppDependencies): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController],
      providers: [
        { provide: DATABASE, useValue: db },
        NotificationWorker,
        {
          provide: EventConsumer,
          inject: [NotificationWorker],
          useFactory: (worker: NotificationWorker) =>
            new EventConsumer({
              brokers: config.KAFKA_BROKERS,
              groupId: NOTIFIER_GROUP_ID,
              topic: ORDER_EVENTS_TOPIC,
              enabled: config.CONSUMER_ENABLED,
              handle: (value) => worker.handle(value),
            }),
        },
      ],
    };
  }
}
