import type { Logger } from '@blinkut/platform';
import { createHttpApp } from '@blinkut/service-kit';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule, type AppDependencies } from './app.module.js';

export function createApp(
  logger: Logger,
  dependencies: AppDependencies,
): Promise<NestFastifyApplication> {
  return createHttpApp(AppModule.forRoot(dependencies), logger);
}
