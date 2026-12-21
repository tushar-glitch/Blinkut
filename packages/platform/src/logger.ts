import { pino, type DestinationStream, type Logger } from 'pino';
import { currentCorrelation } from './correlation.js';

export type { Logger };

export interface LoggerOptions {
  level?: string;
  destination?: DestinationStream;
}

export function createLogger(service: string, options: LoggerOptions = {}): Logger {
  const config: pino.LoggerOptions = {
    level: options.level ?? 'info',
    base: { service },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label) => ({ level: label }) },
    redact: {
      paths: ['req.headers.authorization', 'req.headers["x-signature"]', '*.token'],
      censor: '[redacted]',
    },
    mixin: () => {
      const correlation = currentCorrelation();
      return correlation ? { ...correlation } : {};
    },
  };
  return options.destination ? pino(config, options.destination) : pino(config);
}
