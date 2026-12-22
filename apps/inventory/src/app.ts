import 'reflect-metadata';
import type { IncomingMessage } from 'node:http';
import {
  CORRELATION_ID_HEADER,
  correlationIdFrom,
  runWithCorrelation,
  type Logger as PinoLogger,
} from '@blinkut/platform';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule, type AppDependencies } from './app.module.js';
import { NestPinoLogger } from './infrastructure/nest-logger.js';

export function createApp(
  logger: PinoLogger,
  dependencies: AppDependencies,
): Promise<NestFastifyApplication> {
  const adapter = new FastifyAdapter({
    loggerInstance: logger,
    genReqId: (req: IncomingMessage) => correlationIdFrom(req.headers[CORRELATION_ID_HEADER]),
  });

  adapter.getInstance().addHook('onRequest', (req, reply, done) => {
    void reply.header(CORRELATION_ID_HEADER, req.id);
    runWithCorrelation({ correlationId: req.id }, done);
  });

  Logger.overrideLogger(new NestPinoLogger(logger));
  return NestFactory.create<NestFastifyApplication>(AppModule.forRoot(dependencies), adapter);
}
