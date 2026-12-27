import 'reflect-metadata';
import type { IncomingMessage } from 'node:http';
import {
  CORRELATION_ID_HEADER,
  correlationIdFrom,
  runWithCorrelation,
  type Logger as PinoLogger,
} from '@blinkut/platform';
import { Logger, type DynamicModule } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { LogController } from 'fastify';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { httpRequestDuration, metricsRegistry } from './metrics.js';
import { NestPinoLogger } from './nest-logger.js';

// Every request runs inside a correlation context taken from (or minted for) x-correlation-id.
export function createHttpApp(
  module: DynamicModule,
  logger: PinoLogger,
  // Keeps each request's exact bytes as req.rawBody, for verifying signed webhooks.
  options: { rawBody?: boolean } = {},
): Promise<NestFastifyApplication> {
  const adapter = new FastifyAdapter({
    loggerInstance: logger,
    genReqId: (req: IncomingMessage) => correlationIdFrom(req.headers[CORRELATION_ID_HEADER]),
    // One line per request, written by the onResponse hook below. The logger's mixin already
    // stamps the correlation id on it.
    logController: new LogController({ disableRequestLogging: true }),
  });

  adapter.getInstance().addHook('onRequest', (req, reply, done) => {
    void reply.header(CORRELATION_ID_HEADER, req.id);
    runWithCorrelation({ correlationId: req.id }, done);
  });

  const instance = adapter.getInstance();

  instance.get('/metrics', async (_req, reply) => {
    void reply.type(metricsRegistry.contentType);
    return metricsRegistry.metrics();
  });

  instance.addHook('onResponse', (req, reply, done) => {
    // The route template, never the raw URL, so ids in paths cannot explode label cardinality.
    const route = req.routeOptions.url ?? 'unmatched';
    if (route === '/metrics' || route === '/health') {
      done();
      return;
    }
    httpRequestDuration
      .labels(req.method, route, String(reply.statusCode))
      .observe(reply.elapsedTime / 1000);
    // Failures and shedding always stand out. A sold-out answer is the most common response of a
    // sale by far and says nothing new per request (reservations_total counts them), so it is
    // logged only at debug.
    const level =
      reply.statusCode >= 500
        ? 'error'
        : reply.statusCode === 429
          ? 'warn'
          : reply.statusCode === 409
            ? 'debug'
            : 'info';
    req.log[level](
      {
        method: req.method,
        route,
        statusCode: reply.statusCode,
        responseTimeMs: Math.round(reply.elapsedTime * 10) / 10,
      },
      'request completed',
    );
    done();
  });

  Logger.overrideLogger(new NestPinoLogger(logger));
  // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- Nest declares its options as a class but only reads plain fields
  return NestFactory.create<NestFastifyApplication>(module, adapter, {
    rawBody: options.rawBody ?? false,
  });
}
