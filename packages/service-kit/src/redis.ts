import type { Logger } from '@blinkut/platform';
import { createClient } from 'redis';

export const REDIS = Symbol('REDIS');

// The slice of the client the services use.
export interface Redis {
  readonly isOpen: boolean;
  connect(): Promise<unknown>;
  close(): Promise<void>;
  get(key: string): Promise<string | null>;
  set(
    key: string,
    value: string,
    options: { expiration: { type: 'PX'; value: number } },
  ): Promise<unknown>;
  del(key: string): Promise<number>;
  eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
}

// Redis only ever makes things faster or fairer, never correct: commands fail fast instead of
// queueing while it is away, and every caller has a fallback.
export function createRedis(url: string, logger: Logger): Redis {
  const client = createClient({
    url,
    disableOfflineQueue: true,
    socket: {
      connectTimeout: 1000,
      reconnectStrategy: (retries: number) => Math.min(retries * 100, 2000),
    },
  });
  client.on('error', (error: unknown) => {
    logger.warn({ err: error }, 'redis unavailable');
  });
  return client.withCommandOptions({ timeout: 100, rejectInFlight: true });
}
