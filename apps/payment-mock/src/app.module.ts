import {
  HealthController,
  INTERNAL_API_TOKEN,
  InternalTokenGuard,
  ProblemFilter,
} from '@blinkut/service-kit';
import { Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { PROVIDER_CONFIG, type ProviderConfig } from './config.js';
import { PaymentProviderService, RANDOM } from './payment-provider.service.js';
import { PaymentsController } from './payments.controller.js';
import { WebhookSender } from './webhook-sender.js';

@Module({})
export class AppModule {
  static forRoot(config: ProviderConfig, random: () => number = Math.random): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController, PaymentsController],
      providers: [
        { provide: PROVIDER_CONFIG, useValue: config },
        { provide: INTERNAL_API_TOKEN, useValue: config.PROVIDER_API_KEY },
        { provide: RANDOM, useValue: random },
        { provide: APP_FILTER, useClass: ProblemFilter },
        InternalTokenGuard,
        PaymentProviderService,
        WebhookSender,
      ],
    };
  }
}
